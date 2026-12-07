(() => {
  "use strict";

  const nonempty = value => typeof value === "string" && value.trim().length > 0;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const legacy = proofs => (proofs ?? []).filter(proof => !Object.hasOwn(proof, "slotId"));
  const unchanged = (snapshot, status, text) => ({ snapshot, changed: false, results: [{ status, text }] });

  function contentOf(event, ageRoom) {
    const content = [event.text, event.speakerRole, event.speakerName ?? null, event.speakerKey ?? null];
    if (ageRoom && (event.targetKeys !== undefined || event.ageProgressionConfirmed !== undefined)) {
      content.push(event.targetKeys ?? null, event.ageProgressionConfirmed ?? null);
    }
    return content;
  }

  async function digest(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function fingerprint(event, ageRoom) {
    // Keep the original scalar byte representation so a v3/v4 candidate can be reselected.
    return digest(event.utterances ? ["utterances", event.utterances.map(part =>
      [part.utteranceId, part.order, ...contentOf(part, true)])] : contentOf(event, ageRoom));
  }

  function validateSpeech(event) {
    if (typeof event.text !== "string" || (!event.text.trim() && event.confirmedEmpty !== true)) {
      return "발화의 전체 본문을 확인할 수 없습니다.";
    }
    if (!["character", "narrator"].includes(event.speakerRole) ||
        (event.speakerRole === "character" && !nonempty(event.speakerName)) ||
        (event.speakerName != null && !nonempty(event.speakerName)) ||
        (event.speakerKey != null && !nonempty(event.speakerKey))) return "화자 정보를 확인할 수 없습니다.";
    if ((event.targetKeys !== undefined && (!Array.isArray(event.targetKeys) ||
        ![...event.targetKeys].every(nonempty) || new Set(event.targetKeys).size !== event.targetKeys.length)) ||
        (event.ageProgressionConfirmed !== undefined && typeof event.ageProgressionConfirmed !== "boolean")) {
      return "경과 대상의 식별 키와 나이 증가 확인 상태를 판별할 수 없습니다.";
    }
    return null;
  }

  const speechFields = ["text", "speakerRole", "speakerName", "speakerKey", "targetKeys", "ageProgressionConfirmed"];
  const childFields = new Set(["utteranceId", "order", ...speechFields]);

  function validateComposition(event) {
    if (event.composition !== "complete" || !Array.isArray(event.utterances) || !event.utterances.length ||
        [...speechFields, "confirmedEmpty"].some(key => Object.hasOwn(event, key))) {
      return "후보 전체의 발화 구성과 본문을 확인할 수 없습니다.";
    }
    const ids = new Set(), speakers = new Map();
    for (const [index, part] of event.utterances.entries()) {
      if (!part || Object.keys(part).some(key => !childFields.has(key)) || !nonempty(part.utteranceId) ||
          ids.has(part.utteranceId) || part.order !== index + 1) return "발화 식별자 또는 후보 내 순서가 불완전하거나 중복되었습니다.";
      const reason = validateSpeech(part);
      if (reason) return reason;
      ids.add(part.utteranceId);
      if (part.speakerKey != null) {
        const attribution = JSON.stringify([part.speakerName?.trim() ?? null, part.speakerRole]);
        if (speakers.has(part.speakerKey) && speakers.get(part.speakerKey) !== attribution) {
          return "같은 화자 키에 서로 다른 화자 정보가 연결되어 있습니다.";
        }
        speakers.set(part.speakerKey, attribution);
      }
    }
    return null;
  }

  function validateEvent(room, event) {
    if (!event || event.roomId !== room.roomId || !nonempty(event.slotId) || !nonempty(event.eventId) ||
        Object.hasOwn(event, "utteranceId") || Object.hasOwn(event, "utteranceOrder") ||
        !positive(event.order) || !positive(event.eventVersion)) return "대화방·답변 위치·순서·이벤트 버전이 필요합니다.";
    if (Object.hasOwn(event, "expectedRevision") &&
        (!Number.isSafeInteger(event.expectedRevision) || event.expectedRevision < 0)) {
      return "기준 revision은 0 이상의 정수여야 합니다.";
    }
    if (event.type === "delete") {
      if (event.confirmed !== true || ["candidateId", "version", "utterances", "composition", "confirmedEmpty", ...speechFields]
          .some(key => Object.hasOwn(event, key)) ||
          (Object.hasOwn(event, "isSelected") && event.isSelected !== true) ||
          (Object.hasOwn(event, "isComplete") && event.isComplete !== true) ||
          (Object.hasOwn(event, "isPreview") && event.isPreview !== false)) {
        return "답변 위치 전체가 삭제되었다는 명시적 확인이 필요합니다.";
      }
      return null;
    }
    if (!["select", "edit"].includes(event.type)) return "지원하는 선택·수정·삭제 이벤트가 아닙니다.";
    if (!nonempty(event.candidateId) || !positive(event.version)) return "후보 ID와 버전이 필요합니다.";
    if (event.isSelected !== true || event.isComplete !== true || event.isPreview !== false) {
      return "현재 선택되고 생성이 완료된 일반 답변만 반영합니다.";
    }
    return Object.hasOwn(event, "utterances") || Object.hasOwn(event, "composition")
      ? validateComposition(event) : validateSpeech(event);
  }

  function blocksDetail(room, entryId, label) {
    return room.tombstones.some(mark => mark.kind === "detail" && mark.entryId === entryId &&
      (!mark.label || mark.label === label || mark.manualLabel === label));
  }

  function allocateIds(room) {
    // validateRoom also reserves IDs of temporarily unprojected bindings.
    const used = window.ZetaJournal.validateRoom(room, room.roomId);
    return () => {
      let id;
      do { id = crypto.randomUUID(); } while (used.has(id));
      used.add(id);
      return id;
    };
  }

  // A key can identify a speaker across slots. Without a key an appearance belongs
  // only to this candidate, never to a namesake in a later message.
  function extract(room, event, newId, now, report) {
    const claims = [];
    const local = new Map();
    const ambiguous = new Set();
    const speakerName = event.speakerName?.trim() ?? null;
    const statements = window.ZetaJournal.readTimelineStatements(event.text);
    if (!statements.length) report("unsupported", "본문에 확정할 수 있는 문장 구조가 없습니다.");
    if (statements[0]?.kind === "uncertain") report("held", statements[0].reason);

    function appearance(name, key, kind, ruleId, sentence) {
      const scope = event.utteranceId ? [String(event.version), event.utteranceId] : [];
      const identity = JSON.stringify(key != null ? ["speaker", key] :
        ["appearance", event.slotId, event.candidateId, ...scope, kind, name]);
      let binding = room.timeline.bindings.find(item => item.identity === identity);
      const known = key != null && room.entries.find(entry => entry.speakerKey === key);
      const entryId = binding?.entryId ?? (known ? known.id : null);
      const blocked = room.tombstones.some(mark => mark.kind === "entry" &&
        (mark.id === entryId || (key != null && mark.speakerKey === key) ||
        (!entryId && (!mark.name || ((mark.name === name || mark.manualName === name) && (!key || !mark.speakerKey))))));
      if (blocked) {
        report("held", name + "은 삭제한 개체이거나 삭제 기록과 구분할 수 없어 보류했습니다.");
        return null;
      }
      const namesakes = room.entries.filter(entry => entry.name === name || entry.collectedName === name);
      // An exclusively automatic appearance withdrawn by this very event is no
      // longer a competing identity. Keep every manual or independently seen one.
      const competes = entry => entry.nameSource === "manual" || entry.details.some(item => item.source === "manual") ||
        entry.nameEvidence.some(proof => proof.slotId !== event.slotId);
      if (!entryId && namesakes.some(entry => (!key || !entry.speakerKey) && competes(entry))) {
        report("held", name + "과 이름이 같은 개체의 식별 정보를 확인할 수 없습니다.");
        return null;
      }
      if (!binding) {
        binding = { identity, entryId: entryId ?? newId(), details: [] };
        room.timeline.bindings.push(binding);
      }
      claims.push({ kind: "name", entryId: binding.entryId, label: "이름", value: name, ruleId,
        sentence, speakerName, collectedAt: now });
      return binding.entryId;
    }

    const speaker = event.speakerRole === "character"
      ? appearance(speakerName, event.speakerKey, "speaker", "name.speaker", "화자: " + speakerName) : null;
    if (speaker) local.set(speakerName, speaker);
    const intros = statements.filter(item => item.kind === "name");
    for (const item of intros) {
      if (local.has(item.name) || intros.some(other => other !== item &&
          ((other.name === item.name && other.referent !== item.referent) ||
           (other.name !== item.name && (other.referent === item.referent ||
             ["개체", "label"].includes(item.referent) || ["개체", "label"].includes(other.referent)))))) {
        ambiguous.add(item.name);
      }
    }
    for (const item of intros) {
      if (ambiguous.has(item.name)) {
        report("held", item.name + "의 이름 소개가 가리키는 개체가 불명확합니다.");
      } else if (!local.has(item.name)) {
        const id = appearance(item.name, null, "introduction", item.ruleId, item.sentence);
        if (id) local.set(item.name, id);
      }
    }

    const groups = new Map();
    for (const fact of statements.filter(item => ["fact", "change"].includes(item.kind))) {
      const entryId = fact.subject === null ? speaker : !ambiguous.has(fact.subject) && local.get(fact.subject);
      if (!entryId || (fact.kind === "change" && (!event.speakerKey || entryId !== speaker))) {
        report("held", fact.label + "의 대상 개체를 신뢰할 수 있게 식별하지 못했습니다.");
        continue;
      }
      if (blocksDetail(room, entryId, fact.label)) {
        report("held", fact.label + "은 사용자가 삭제한 항목과 겹쳐 자동 등록을 보류했습니다.");
        continue;
      }
      const group = JSON.stringify([entryId, fact.label]);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push({ entryId, fact });
    }
    for (const items of groups.values()) {
      const { fact: first } = items[0];
      if (items.some(({ fact }) => fact.kind !== first.kind || fact.value !== first.value || fact.from !== first.from)) {
        report("conflict", first.label + "에 한 답변 안에서 서로 다른 단정 또는 변경이 제시되었습니다.");
        continue;
      }
      const seen = new Set();
      for (const { entryId, fact } of items) {
        const key = JSON.stringify([fact.ruleId, fact.sentence]);
        if (seen.has(key)) continue;
        seen.add(key);
        const claim = { kind: fact.kind, entryId, label: fact.label, value: fact.value, ruleId: fact.ruleId,
          sentence: fact.sentence, speakerName, collectedAt: now };
        if (fact.from !== undefined) claim.from = fact.from;
        claims.push(claim);
      }
    }
    return claims;
  }

  function asProof(roomId, slot, claim) {
    const proof = { roomId, messageId: slot.slotId, slotId: slot.slotId, candidateId: slot.candidateId,
      version: slot.version, order: slot.order, ruleId: claim.ruleId, sentence: claim.sentence,
      speakerName: claim.speakerName, ...JournalPositions.attribution(slot), collectedAt: claim.collectedAt, value: claim.value };
    if (claim.from !== undefined) proof.from = claim.from;
    return proof;
  }

  // Only still-active claims enter the fold. Earlier applied epochs are history,
  // never inputs from an invalidated candidate. Legacy proofs have no known order.
  function resolveDetail(old, records, notify) {
    const baseline = legacy(old?.evidence);
    const history = [];
    let current = baseline.length ? { value: old.value, evidence: baseline } : null;
    const oldProofs = [...(old?.evidence ?? []), ...(old?.history ?? []).flatMap(epoch => epoch.evidence)];
    const proofKey = proof => JSON.stringify([proof.slotId, proof.candidateId, proof.version, proof.utteranceId, proof.ruleId, proof.sentence]);
    const accepted = new Set(oldProofs.filter(proof => proof.slotId).map(proofKey));
    let pending = [];
    function valueBeforeChange() {
      if (current) return current.value;
      const values = new Set(pending.map(record => record.claim.value));
      if (values.size === 1) return [...values][0];
      const established = new Set(pending.filter(record => accepted.has(proofKey(record.proof))).map(record => record.claim.value));
      return established.size === 1 ? [...established][0] : undefined;
    }
    function applyFacts(value) {
      if (!current && value !== undefined) current = { value, evidence: [] };
      for (const record of pending) {
        if (current && current.value === record.claim.value) current.evidence.push(record.proof);
        else notify(record, "conflict", "다른 일반 단정과 충돌해 갱신을 보류했습니다.");
      }
      pending = [];
    }
    let appliedChangeUnit = null;
    let awaitingScope = false;
    function canAdvanceAge(before) {
      return !baseline.length && !awaitingScope && !pending.some(item => item.claim.value !== before);
    }
    for (const record of records) {
      const { claim, proof } = record;
      if (claim.kind === "fact") { pending.push(record); continue; }
      if (claim.kind === "pendingTime") {
        if (valueBeforeChange() !== undefined) awaitingScope = true;
        continue;
      }
      if (claim.kind === "elapsed") {
        const before = valueBeforeChange();
        const age = window.ZetaJournal.age.numericAge(before);
        if (age === null || !canAdvanceAge(before) || !Number.isSafeInteger(age + proof.years)) {
          notify(record, "held", "이전 기준 나이·확정 범위·상충 근거를 확인할 수 없어 시간 경과를 보류했습니다.");
          continue;
        }
        applyFacts(before);
        history.push(current);
        const value = (age + proof.years) + "세";
        current = { value, evidence: [{ ...proof, value }] };
        continue;
      }
      // Two equivalent change sentences in one message describe one transition.
      const unit = JSON.stringify([proof.slotId, proof.utteranceId]);
      if (appliedChangeUnit === unit) {
        current.evidence.push(proof);
        continue;
      }
      const before = valueBeforeChange();
      if (baseline.length && claim.value !== before) {
        notify(record, "held", "대화 순서가 없는 기존 근거를 보호했습니다.");
      } else if (claim.from !== undefined && claim.from !== before) {
        notify(record, "held", "변경 전 값과 유효한 현재 값을 대조할 수 없습니다.");
      } else {
        // A held transition cannot separate independent facts about the same state.
        applyFacts(before);
        appliedChangeUnit = unit;
        if (current?.value === claim.value) current.evidence.push(proof);
        else {
          if (current) history.push(current);
          current = { value: claim.value, evidence: [proof] };
        }
      }
    }
    const finalValue = valueBeforeChange();
    const ageCanAdvance = canAdvanceAge(finalValue);
    applyFacts(finalValue);
    return { current, history, ageCanAdvance };
  }

  function collectRecords(room, updateScope = false) {
    const records = new Map();
    for (const slot of room.timeline.slots.flatMap(JournalPositions.parts).sort(JournalPositions.compare)) {
      for (const claim of slot.claims) {
        if (!records.has(claim.entryId)) records.set(claim.entryId, []);
        records.get(claim.entryId).push({ claim, proof: asProof(room.roomId, slot, claim) });
      }
      if (slot.elapsed) {
        if (updateScope) window.ZetaJournal.age.updateScope(room, slot, records, resolveDetail);
        window.ZetaJournal.age.addRecords(room, slot, records, resolveDetail);
      }
    }
    return records;
  }

  function project(room, event, now, newId, report, changedClaims, onlyAge = false) {
    const records = collectRecords(room, true);
    const entries = new Map(room.entries.map(entry => [entry.id, entry]));
    for (const binding of room.timeline.bindings) {
      const before = entries.get(binding.entryId);
      const all = records.get(binding.entryId) ?? [];
      const appearances = all.filter(record => record.claim.kind === "name");
      if (!before && !appearances.length) continue;
      if (room.tombstones.some(mark => mark.kind === "entry" && mark.id === binding.entryId)) continue;
      const entry = before ? { ...before, details: [...before.details] } : {
        id: binding.entryId, name: appearances[0].claim.value, nameSource: "auto", details: [], createdAt: now, updatedAt: now
      };
      const [identityType, speakerKey] = JSON.parse(binding.identity);
      if (identityType === "speaker") entry.speakerKey = speakerKey;
      if (entry.nameSource === "auto") {
        const proofs = legacy(entry.nameEvidence);
        if (!proofs.length && appearances.length && !appearances.some(record => record.claim.value === entry.name)) {
          entry.name = appearances[0].claim.value;
        }
        entry.nameEvidence = proofs.concat(appearances.filter(record => record.claim.value === entry.name).map(record => record.proof));
        if (!entry.nameEvidence.length) entry.appearanceMissing = true;
        else delete entry.appearanceMissing;
      } else if (entry.nameEditedAt) {
        if (appearances.length) delete entry.appearanceMissing;
        else entry.appearanceMissing = true;
      }
      if (!before) report("registered", entry.name + " 개체를 등록했습니다.");
      if (appearances.some(record => record.proof.slotId === event.slotId && record.claim.value !== entry.name)) {
        report("conflict", "같은 화자 ID의 기존 이름 " + entry.name + "을 유지합니다.");
      }

      const facts = all.filter(record => record.claim.kind !== "name");
      const labels = new Set([...facts.map(record => record.claim.label), ...binding.details.map(item => item.label)]);
      for (const label of labels) {
        if (onlyAge && label !== "나이") continue;
        const matching = entry.details.filter(item => item.label === label || item.collectedLabel === label);
        const relevant = facts.filter(record => record.claim.label === label);
        const fromEvent = relevant.some(record => record.proof.slotId === event.slotId);
        const affected = fromEvent || changedClaims.some(claim => claim.entryId === entry.id && claim.label === label);
        const notify = (record, status, message) => {
          if (affected) report(status, entry.name + " · " + label + " (순서 " + record.proof.order + ") " + message);
        };
        if (matching.length > 1 || matching[0]?.source === "manual" || blocksDetail(room, entry.id, label)) {
          if (fromEvent) report("held", entry.name + " · " + label + "의 수동값·삭제 기록 또는 중복 항목을 보호했습니다.");
          // Even protected or ambiguous fields must not display withdrawn proofs.
          // Re-evaluate only the automatic item's *own* still-valid accepted proofs.
          for (const detail of matching.filter(item => item.source === "auto")) {
            const accepts = [...detail.evidence, ...(detail.history ?? []).flatMap(epoch => epoch.evidence)];
            const retained = relevant.filter(record => accepts.some(proof => proof.slotId === record.proof.slotId &&
              proof.candidateId === record.proof.candidateId && proof.version === record.proof.version &&
              proof.utteranceId === record.proof.utteranceId &&
              proof.ruleId === record.proof.ruleId && proof.sentence === record.proof.sentence));
            const resolved = resolveDetail(detail, retained, () => {});
            updateDetail(detail, resolved, false);
          }
          continue;
        }
        const old = matching[0];
        const resolved = resolveDetail(old, relevant, notify);
        updateDetail(old, resolved, fromEvent);

        function updateDetail(previous, { current, history }, reportSuccess) {
          if (!current) {
            if (previous) {
              entry.details = entry.details.filter(item => item.id !== previous.id);
              report("removed", entry.name + " · " + label + "에 적용할 근거가 없어 자동 항목을 거두었습니다.");
            }
            return;
          }
          let ref = binding.details.find(item => item.label === label);
          if (!ref) {
            ref = { label, id: previous?.id ?? newId() };
            binding.details.push(ref);
          }
          const detail = previous ? { ...previous } : {
            id: ref.id, label, source: "auto", createdAt: now, updatedAt: now
          };
          detail.value = current.value;
          detail.evidence = current.evidence;
          if (history.length) detail.history = history;
          else delete detail.history;
          if (previous) {
            if (JSON.stringify(detail) !== JSON.stringify(previous)) detail.updatedAt = now;
            entry.details[entry.details.findIndex(item => item.id === previous.id)] = detail;
          } else entry.details.push(detail);
          if (previous && previous.value !== detail.value) {
            report("updated", entry.name + " · " + label + "을 " + previous.value + "에서 " + detail.value + "로 갱신했습니다.");
          } else if (!previous && affected && current.evidence.every(proof => proof.slotId !== event.slotId)) {
            report("updated", entry.name + " · " + label + "을 남은 근거에 따라 " + detail.value + "로 복구했습니다.");
          } else if (reportSuccess && current.evidence.some(proof => proof.slotId === event.slotId)) {
            report(previous?.value === detail.value ? "duplicate" : "registered",
              entry.name + " · " + label + "의 현재 값은 " + detail.value + "입니다.");
          }
        }
      }
      if (entry.nameSource === "auto" && entry.appearanceMissing && entry.details.length === 0) {
        entries.delete(entry.id);
        report("removed", entry.name + "의 등장 근거가 모두 사라져 자동 개체를 거두었습니다.");
      } else {
        if (before && JSON.stringify(entry) !== JSON.stringify(before)) entry.updatedAt = now;
        entries.set(entry.id, entry);
      }
    }
    room.entries = [...entries.values()];
    if (event.type === "delete" || room.schemaVersion >= 4) {
      const slotsById = new Map(room.timeline.slots.map(slot => [slot.slotId, slot]));
      const consentIds = new Set(room.timeline.slots.flatMap(slot =>
        slot.candidates.flatMap(candidate =>
          (candidate.decisions ?? [candidate.decision]).flatMap(decision => decision?.entryIds ?? []))));
      room.timeline.bindings = room.timeline.bindings.filter(binding => {
        const identity = JSON.parse(binding.identity);
        if (identity[0] !== "appearance") return true;
        const slot = slotsById.get(identity[1]);
        // A compound appearance cannot recur after its candidate version is replaced.
        // An inactive candidate at the same version can still be selected again.
        const obsolete = slot?.deleted || (identity.length === 7 && !slot?.candidates.some(candidate =>
          candidate.candidateId === identity[2] && String(candidate.version) === identity[3]));
        return !obsolete || entries.has(binding.entryId) || consentIds.has(binding.entryId) ||
          room.tombstones.some(mark => mark.id === binding.entryId || mark.entryId === binding.entryId);
      });
    }
  }

  function captureCandidate(room, slot, event, candidate, newId, now, report) {
    if (!event.utterances) {
      if (!window.ZetaJournal.age.capture(room, slot, event, candidate, now, report)) {
        slot.claims = extract(room, event, newId, now, report);
      }
      return;
    }
    candidate.utteranceIds = event.utterances.map(part => part.utteranceId);
    slot.utterances = event.utterances.map(input => {
      const { utteranceId, order, speakerRole } = input;
      const part = { utteranceId, order, speakerRole, speakerName: input.speakerName?.trim() ?? null, claims: [] };
      if (input.speakerKey != null) part.speakerKey = input.speakerKey;
      const decision = candidate.decisions?.find(item => item.utteranceId === utteranceId);
      if (!window.ZetaJournal.age.capture(room, part, input, { decision }, now, report)) {
        // extract only needs the parent identity and this utterance's speech.
        part.claims = extract(room, { slotId: slot.slotId, candidateId: slot.candidateId,
          version: slot.version, ...input }, newId, now, report);
      }
      return part;
    });
  }

  async function analyzeEvent(snapshot, input) {
    const event = structuredClone(input);
    const reason = validateEvent(snapshot, event);
    if (reason) return unchanged(snapshot, "held", reason);
    const state = snapshot.timeline;
    if (snapshot.processedMessages?.some(mark => mark.messageId === event.slotId)) {
      return unchanged(snapshot, "held", "후보·순서가 없는 기존 메시지를 변경 이벤트와 연결할 수 없습니다.");
    }
    const old = state?.slots.find(item => item.slotId === event.slotId);
    const candidate = old?.candidates.find(item => item.candidateId === event.candidateId);
    const hash = event.type === "delete" ? null : await fingerprint(event, true);
    const eventHash = await digest([event.roomId, event.slotId, event.type, event.order, event.eventVersion,
      event.candidateId ?? null, event.version ?? null, hash, event.confirmedEmpty ?? null]);
    const alreadySeen = id => state?.eventDigests?.find(item => item.eventId === id)?.fingerprint;
    if (state?.eventIds.includes(event.eventId)) {
      const stored = alreadySeen(event.eventId);
      if (!stored) return unchanged(snapshot, "held", "이전 형식의 이벤트 ID에 저장된 내용 지문이 없어 재처리를 보류했습니다.");
      return stored === eventHash ? unchanged(snapshot, "duplicate", "이미 반영한 변경 이벤트입니다.") :
        unchanged(snapshot, "conflict", "같은 이벤트 ID에 서로 다른 변경이 전달되었습니다.");
    }
    if (old && old.eventVersion === event.eventVersion) {
      return alreadySeen(old.eventId) === eventHash ? unchanged(snapshot, "duplicate", "동일한 변경을 이미 반영했습니다.") :
        unchanged(snapshot, "conflict", "같은 답변 위치의 이벤트 버전에 서로 다른 변경이 전달되었습니다.");
    }
    if (old && old.eventVersion > event.eventVersion) return unchanged(snapshot, "held", "이전 버전의 이벤트입니다.");
    if ((old && old.order !== event.order) || state?.slots.some(item => item.slotId !== event.slotId && item.order === event.order)) {
      return unchanged(snapshot, "held", "답변 위치의 고유한 대화 순서를 확인할 수 없습니다.");
    }
    if (old?.deleted) return unchanged(snapshot, "held", "이미 삭제가 확정된 답변 위치입니다.");
    if (event.type !== "delete") {
      if (candidate?.version === event.version && candidate.fingerprint !== hash) {
        return unchanged(snapshot, "conflict", "같은 후보 버전에 서로 다른 내용이나 발화 구성이 전달되었습니다.");
      }
      if (old?.candidateId === event.candidateId && candidate.version === event.version) {
        return unchanged(snapshot, "duplicate", "이미 같은 버전의 후보가 선택되어 있습니다.");
      }
      if (event.type === "edit" && (!candidate || old.candidateId !== event.candidateId || event.version <= candidate.version)) {
        return unchanged(snapshot, "held", "현재 선택된 후보의 더 높은 본문 버전만 수정으로 처리합니다.");
      }
      if (event.type === "select" && candidate && event.version !== candidate.version) {
        return unchanged(snapshot, "held", "기존 후보 버전·지문과 달라 다시 선택할 수 없습니다.");
      }
    }
    if (event.expectedRevision !== undefined && event.expectedRevision !== snapshot.revision) {
      return unchanged(snapshot, "held", "관측 이후 도감 revision이 변경되어 후보 반영을 보류했습니다.");
    }
    const room = window.ZetaJournal.ensureTimelineRoom(snapshot);
    const newId = allocateIds(room);
    room.schemaVersion = 5;
    room.timeline.eventDigests ??= [];
    let slot = room.timeline.slots.find(item => item.slotId === event.slotId);
    if (!slot) {
      slot = { slotId: event.slotId, order: event.order, candidates: [], claims: [] };
      room.timeline.slots.push(slot);
    }
    const now = new Date().toISOString();
    const results = [];
    function report(status, text) {
      if (!results.some(item => item.status === status && item.text === text)) results.push({ status, text });
    }
    const previousClaims = JournalPositions.parts(slot).flatMap(part => [...part.claims,
      ...(part.elapsed?.entryIds ?? []).map(entryId => ({ entryId, label: "나이" }))]);
    room.timeline.eventIds.push(event.eventId);
    room.timeline.eventDigests.push({ eventId: event.eventId, fingerprint: eventHash });
    slot.eventId = event.eventId;
    slot.eventVersion = event.eventVersion;
    slot.deleted = event.type === "delete";
    slot.claims = [];
    delete slot.elapsed;
    delete slot.utterances;
    if (slot.deleted) {
      for (const item of slot.candidates) {
        delete item.decision;
        delete item.decisions;
      }
      delete slot.candidateId;
      delete slot.version;
      report("removed", "삭제가 확인되어 이 답변 위치의 근거를 제외하고 다시 계산했습니다.");
    } else {
      slot.candidateId = event.candidateId;
      slot.version = event.version;
      let record = slot.candidates.find(item => item.candidateId === event.candidateId);
      if (!record) {
        record = { candidateId: event.candidateId };
        slot.candidates.push(record);
      } else if (record.version !== event.version) {
        delete record.decision;
        delete record.decisions;
        delete record.utteranceIds;
      }
      Object.assign(record, { version: event.version, fingerprint: hash });
      captureCandidate(room, slot, event, record, newId, now, report);
    }
    project(room, event, now, newId, report, previousClaims);
    if (JournalPositions.parts(slot).some(part => part.elapsed?.mode === "pending")) {
      report("held", "시간 경과의 대상과 일반적인 나이 증가 여부를 확인해 주세요.");
    }
    if (!results.length) report("registered", "답변의 현재 선택과 유효한 근거를 반영했습니다.");
    return { snapshot: room, changed: true, results };
  }

  function listElapsed(room) {
    if (room.schemaVersion < 4) return [];
    const records = collectRecords(room);
    return room.timeline.slots.flatMap(JournalPositions.parts).filter(slot => slot.elapsed).sort(JournalPositions.compare).map(slot => {
      const { slotId, candidateId, version, eventVersion, order, elapsed } = slot;
      const eligible = window.ZetaJournal.age.eligibleEntries(room, slot, records, resolveDetail);
      return { slotId, candidateId, version, eventVersion, order, ...JournalPositions.attribution(slot),
        expectedRevision: room.revision, years: elapsed.years,
        names: [...elapsed.names], sentence: elapsed.sentence, mode: elapsed.mode,
        entryIds: [...elapsed.entryIds], eligibleIds: eligible.map(entry => entry.id) };
    });
  }

  function analyzeAgeDecision(snapshot, input) {
    if (snapshot.schemaVersion < 4 || !input || input.roomId !== snapshot.roomId ||
        !Array.isArray(input.entryIds) || ![...input.entryIds].every(nonempty) ||
        new Set(input.entryIds).size !== input.entryIds.length) {
      return unchanged(snapshot, "held", "대화방과 선택한 개체 ID를 확인해 주세요.");
    }
    const slot = snapshot.timeline.slots.find(item => item.slotId === input.slotId);
    const part = slot && JournalPositions.parts(slot).find(item => item.utteranceId === input.utteranceId);
    if (!part?.elapsed || slot.candidateId !== input.candidateId || slot.version !== input.version ||
        slot.eventVersion !== input.eventVersion) {
      return unchanged(snapshot, "held", "시간 경과 후보나 버전이 변경되었습니다. 현재 근거를 확인해 주세요.");
    }
    const mode = input.entryIds.length ? "user" : "cancelled";
    const ids = [...input.entryIds].sort();
    if (input.expectedRevision !== snapshot.revision) {
      return unchanged(snapshot, "held", "대상 선택 이후 도감이 변경되었습니다. 현재 기록에서 다시 확인해 주세요.");
    }
    if (part.elapsed.mode === mode && ids.length === part.elapsed.entryIds.length &&
        ids.every(id => part.elapsed.entryIds.includes(id))) {
      return unchanged(snapshot, "duplicate", "이 시간 경과의 적용 범위가 이미 저장되어 있습니다.");
    }
    const eligible = window.ZetaJournal.age.eligibleEntries(snapshot, part, collectRecords(snapshot), resolveDetail);
    if (ids.some(id => !eligible.some(entry => entry.id === id))) {
      return unchanged(snapshot, "held", "선택한 대상의 이전 기준 나이와 수동 수정·삭제 여부를 확인해 주세요.");
    }
    const room = structuredClone(snapshot);
    const newId = allocateIds(room);
    const target = room.timeline.slots.find(item => item.slotId === slot.slotId);
    const elapsed = JournalPositions.parts(target).find(item => item.utteranceId === input.utteranceId).elapsed;
    const affected = [...new Set([...elapsed.entryIds, ...ids])].map(entryId => ({ entryId, label: "나이" }));
    elapsed.entryIds = ids;
    elapsed.mode = mode;
    const candidate = target.candidates.find(item => item.candidateId === target.candidateId);
    if (target.utterances) {
      candidate.decisions = (candidate.decisions ?? []).filter(item => item.utteranceId !== input.utteranceId);
      candidate.decisions.push({ utteranceId: input.utteranceId, entryIds: [...ids] });
    } else candidate.decision = { entryIds: [...ids] };
    const results = [{ status: mode === "user" ? "updated" : "held", text: mode === "user"
      ? "선택한 개체에만 시간 경과를 적용했습니다." : "이 후보의 시간 경과 적용을 취소했습니다." }];
    project(room, target, new Date().toISOString(), newId, (status, text) => results.push({ status, text }), affected);
    return { snapshot: room, changed: true, results };
  }

  function reprojectAges(snapshot) {
    const room = structuredClone(snapshot);
    project(room, {}, new Date().toISOString(), allocateIds(room), () => {}, [], true);
    return room;
  }

  Object.assign(window.ZetaJournal, { validateEvent, analyzeEvent, listElapsed, analyzeAgeDecision, reprojectAges });
})();
