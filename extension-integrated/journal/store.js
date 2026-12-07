// A scalar slot is already one analysis unit. Compound units borrow their parent
// position while keeping their own order and a reference to their elapsed record.
const JournalPositions = (() => {
  function parts(slot) {
    if (!slot.utterances) return [slot];
    return slot.utterances.map(part => ({
      slotId: slot.slotId, candidateId: slot.candidateId, version: slot.version,
      eventVersion: slot.eventVersion, order: slot.order,
      utteranceId: part.utteranceId, utteranceOrder: part.order,
      speakerName: part.speakerName, speakerRole: part.speakerRole, speakerKey: part.speakerKey,
      claims: part.claims, elapsed: part.elapsed
    }));
  }

  function compare(a, b) {
    return a.order - b.order || (a.utteranceOrder ?? 0) - (b.utteranceOrder ?? 0);
  }

  function attribution(unit) {
    if (!unit.utteranceId) return {};
    const fields = { utteranceId: unit.utteranceId, utteranceOrder: unit.utteranceOrder,
      speakerName: unit.speakerName, speakerRole: unit.speakerRole };
    if (unit.speakerKey != null) fields.speakerKey = unit.speakerKey;
    return fields;
  }

  return Object.freeze({parts, compare, attribution});
})();

(() => {
  "use strict";

  class ValidationError extends Error {
    constructor(message, field, row = -1) {
      super(message);
      this.field = field;
      this.row = row;
    }
  }

  class RoomFormatError extends Error {
    constructor() {
      super("지원하지 않거나 손상된 대화방 저장 형식입니다.");
      this.code = "format";
    }
  }

  class RoomConflictError extends Error {
    constructor() {
      super("다른 탭에서 이 대화방을 수정했습니다. 최신 기록을 다시 불러와 주세요.");
      this.code = "conflict";
    }
  }

  function emptyRoom(roomId) {
    return { roomId, schemaVersion: 1, revision: 0, savedAt: null, entries: [], tombstones: [] };
  }

  function ensureTimelineRoom(snapshot) {
    validateRoom(snapshot, snapshot?.roomId);
    const room = structuredClone(snapshot);
    if (room.schemaVersion < 3) {
      // Older evidence remains attached to its original message, with unknown story order.
      room.schemaVersion = 3;
      room.processedMessages ??= [];
      room.timeline = { slots: [], eventIds: [], bindings: [] };
    }
    return room;
  }

  function ensureAgeRoom(snapshot) {
    const room = ensureTimelineRoom(snapshot);
    // A pre-existing age keeps its evidence. Without an ordered source there is no baseline date.
    room.schemaVersion = Math.max(room.schemaVersion, 4);
    return room;
  }

  function validateRoom(room, roomId) {
    function requireData(ok) {
      if (!ok) throw new RoomFormatError();
    }
    const text = value => typeof value === "string" && value.trim().length > 0;
    const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value));
    const ids = new Set();
    const speakerKeys = new Set();
    const messages = new Set();
    const slots = new Map();
    const sourcesBySlot = new Map();
    const bindingOwners = new Map();
    const boundSpeakers = new Map();
    const boundAges = new Set();
    const entriesWithClaims = new Set();
    const elapsedTargets = new Set();
    const storedOwners = new Map();
    function reserve(id) {
      requireData(text(id) && !ids.has(id));
      ids.add(id);
    }

    function onlyFields(record, fields) {
      requireData(record && typeof record === "object" && !Array.isArray(record) &&
        Object.keys(record).every(key => fields.includes(key)));
    }

    function proofKey(item, entryId, label, isName) {
      return JSON.stringify([entryId, label, isName, item.value, item.from ?? null, item.ruleId,
        item.sentence, item.speakerName, item.collectedAt]);
    }

    function validateEvidence(item, entryId, label, value, isName) {
      requireData(item && item.roomId === roomId);
      requireData(item.speakerName === null || text(item.speakerName));
      requireData(text(item.sentence) && text(item.ruleId) && timestamp(item.collectedAt));
      if (item.slotId === undefined) {
        requireData(messages.has(item.messageId) && item.years === undefined && item.mode === undefined);
        if (room.schemaVersion >= 5) {
          requireData(item.utteranceId === undefined && item.utteranceOrder === undefined);
        }
        return;
      }
      const slot = slots.get(item.slotId);
      const fields = ["slotId", "messageId", "roomId", "candidateId", "version", "order", "value",
        "ruleId", "speakerName", "sentence", "collectedAt"];
      requireData(slot && !slot.deleted && item.messageId === slot.slotId &&
        item.order === slot.order && item.candidateId === slot.candidateId && item.version === slot.version);
      const source = sourcesBySlot.get(slot.slotId).get(item.utteranceId);
      requireData(source);
      if (slot.utterances) {
        const unit = source.unit;
        fields.push("utteranceId", "utteranceOrder", "speakerRole", "speakerKey");
        requireData(item.utteranceOrder === unit.order && item.speakerRole === unit.speakerRole &&
          item.speakerKey === unit.speakerKey && item.speakerName === unit.speakerName);
      }
      if (item.years !== undefined) {
        const elapsed = source.unit.elapsed;
        onlyFields(item, [...fields, "years", "mode"]);
        requireData(room.schemaVersion >= 4 && label === "나이" && !isName && elapsed &&
          ["auto", "user"].includes(elapsed.mode) && elapsed.entryIds.includes(entryId));
        requireData(item.value === value && item.years === elapsed.years && item.mode === elapsed.mode &&
          item.ruleId === elapsed.ruleId && item.sentence === elapsed.sentence &&
          item.speakerName === elapsed.speakerName && item.collectedAt === elapsed.collectedAt);
        return;
      }
      onlyFields(item, [...fields, "from"]);
      requireData(item.value === value && source.proofs.has(proofKey(item, entryId, label, isName)));
    }

    // Every accumulated age must start with a dated age declaration. Later stages
    // must be supported by a distinct passage after the preceding stage.
    function validateAgeHistory(detail) {
      const stages = [...(detail.history ?? []), detail];
      if (!stages.some(stage => stage.evidence.some(proof => proof.years !== undefined))) return;
      let previous = null;
      let lastPosition = null;
      for (const stage of stages) {
        requireData(/^(?:0|[1-9][0-9]*)세$/u.test(stage.value));
        const age = Number(stage.value.slice(0, -1));
        requireData(Number.isSafeInteger(age));
        const [first] = stage.evidence;
        if (previous === null) requireData(first.years === undefined);
        else requireData(first.years !== undefined && age === previous + first.years);
        requireData(stage.evidence.slice(1).every(proof => proof.years === undefined));
        for (const proof of stage.evidence) {
          requireData(Number.isSafeInteger(proof.order) && proof.order > 0);
          if (lastPosition) {
            const difference = JournalPositions.compare(proof, lastPosition);
            requireData(proof === first ? difference > 0 : difference >= 0);
          }
          lastPosition = proof;
        }
        previous = age;
      }
    }

    function validateSource(source, evidence, entryId, label, value, isName = false, missing = false) {
      if (source === "manual") {
        requireData(evidence === undefined);
        return;
      }
      requireData(room.schemaVersion >= 2 && source === "auto" && Array.isArray(evidence));
      requireData(missing ? room.schemaVersion >= 3 && evidence.length === 0 : evidence.length > 0);
      for (const item of evidence) validateEvidence(item, entryId, label, value, isName);
    }

    function validateManualEdit(source, editedAt, originalLabel) {
      if (editedAt === undefined && originalLabel === undefined) return;
      requireData(room.schemaVersion >= 2 && source === "manual" && timestamp(editedAt) && text(originalLabel));
    }

    requireData(room && text(roomId) && room.roomId === roomId && [1, 2, 3, 4, 5].includes(room.schemaVersion));
    requireData(Number.isSafeInteger(room.revision) && room.revision >= 0);
    requireData(room.revision === 0 ? room.savedAt === null : timestamp(room.savedAt));
    requireData(Array.isArray(room.entries) && Array.isArray(room.tombstones));
    if (room.schemaVersion >= 2) {
      requireData(Array.isArray(room.processedMessages));
      for (const mark of room.processedMessages) {
        requireData(mark && text(mark.messageId) && !messages.has(mark.messageId));
        requireData(typeof mark.fingerprint === "string" && /^[0-9a-f]{64}$/.test(mark.fingerprint));
        messages.add(mark.messageId);
      }
    } else {
      requireData(room.processedMessages === undefined);
    }
    if (room.schemaVersion >= 3) {
      const { timeline } = room;
      const ordinal = value => Number.isSafeInteger(value) && value >= 1;
      const hash = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
      requireData(timeline && Array.isArray(timeline.eventIds) &&
        Array.isArray(timeline.bindings) && Array.isArray(timeline.slots));
      const timelineFields = ["slots", "eventIds", "bindings"];
      if (room.schemaVersion >= 5) timelineFields.push("eventDigests");
      onlyFields(timeline, timelineFields);
      const eventIds = new Set(timeline.eventIds);
      requireData(eventIds.size === timeline.eventIds.length && timeline.eventIds.every(text));
      if (timeline.eventDigests !== undefined) {
        requireData(Array.isArray(timeline.eventDigests));
        const seen = new Set();
        for (const record of timeline.eventDigests) {
          onlyFields(record, ["eventId", "fingerprint"]);
          requireData(eventIds.has(record.eventId) && !seen.has(record.eventId) && hash(record.fingerprint));
          seen.add(record.eventId);
        }
      }
      const identities = new Set();
      for (const binding of timeline.bindings) {
        requireData(binding && text(binding.identity) && !identities.has(binding.identity) &&
          text(binding.entryId) && !bindingOwners.has(binding.entryId) && Array.isArray(binding.details));
        onlyFields(binding, ["identity", "entryId", "details"]);
        let identity;
        try { identity = JSON.parse(binding.identity); } catch { throw new RoomFormatError(); }
        requireData(Array.isArray(identity) && identity.every(text) && JSON.stringify(identity) === binding.identity);
        const isAppearance = identity[0] === "appearance" &&
          ["speaker", "introduction"].includes(identity.at(-2));
        requireData((identity[0] === "speaker" && identity.length === 2) ||
          (isAppearance && (identity.length === 5 || (room.schemaVersion >= 5 &&
            identity.length === 7 && ordinal(Number(identity[3])) && String(Number(identity[3])) === identity[3]))));
        identities.add(binding.identity);
        bindingOwners.set(binding.entryId, null);
        boundSpeakers.set(binding.entryId, identity[0] === "speaker" ? identity[1] : undefined);
        const labels = new Set();
        for (const item of binding.details) {
          requireData(item && text(item.id) && !bindingOwners.has(item.id) &&
            text(item.label) && !labels.has(item.label));
          onlyFields(item, ["id", "label"]);
          bindingOwners.set(item.id, binding.entryId);
          if (item.label === "나이") boundAges.add(binding.entryId);
          labels.add(item.label);
        }
      }
      const orders = new Set();
      const latestEvents = new Set();
      function validateTargets(entryIds) {
        requireData(Array.isArray(entryIds) && new Set(entryIds).size === entryIds.length);
        for (const id of entryIds) {
          // A saved user choice can also refer to a particular age-bearing
          // appearance by its entry ID, even while its baseline is withdrawn.
          requireData(text(boundSpeakers.get(id)) || boundAges.has(id));
          elapsedTargets.add(id);
        }
      }
      function validateCandidate(candidate) {
        requireData(candidate && text(candidate.candidateId) && ordinal(candidate.version) && hash(candidate.fingerprint));
        const fields = ["candidateId", "version", "fingerprint"];
        if (room.schemaVersion >= 4) fields.push("decision");
        if (room.schemaVersion >= 5) fields.push("utteranceIds", "decisions");
        onlyFields(candidate, fields);
        if (candidate.utteranceIds === undefined) {
          requireData(candidate.decisions === undefined);
          if (candidate.decision !== undefined) {
            onlyFields(candidate.decision, ["entryIds"]);
            validateTargets(candidate.decision.entryIds);
          }
          return;
        }
        const ids = candidate.utteranceIds;
        requireData(candidate.decision === undefined && Array.isArray(ids) && ids.length > 0 && [...ids].every(text));
        const utteranceIds = new Set(ids);
        requireData(utteranceIds.size === ids.length);
        if (candidate.decisions === undefined) return;
        requireData(Array.isArray(candidate.decisions));
        const decided = new Set();
        for (const decision of candidate.decisions) {
          onlyFields(decision, ["utteranceId", "entryIds"]);
          requireData(utteranceIds.has(decision.utteranceId) && !decided.has(decision.utteranceId));
          validateTargets(decision.entryIds);
          decided.add(decision.utteranceId);
        }
      }

      function validateElapsed(elapsed, decision) {
        if (elapsed === undefined) {
          requireData(decision === undefined);
          return;
        }
        onlyFields(elapsed, ["years", "names", "targetKeys", "sentence", "ruleId", "speakerName", "collectedAt", "mode", "entryIds"]);
        requireData(ordinal(elapsed.years) && Array.isArray(elapsed.names) &&
          elapsed.names.every(text) && text(elapsed.sentence) && timestamp(elapsed.collectedAt));
        requireData((elapsed.speakerName === null || text(elapsed.speakerName)) &&
          elapsed.ruleId === (elapsed.names.length ? "time.named" : "time.elapsed"));
        const parsed = window.ZetaJournal.readElapsed(elapsed.sentence);
        requireData(parsed && parsed.ruleId === elapsed.ruleId && parsed.years === elapsed.years &&
          parsed.sentence === elapsed.sentence && parsed.names.length === elapsed.names.length &&
          parsed.names.every((name, index) => name === elapsed.names[index]));
        if (elapsed.targetKeys !== undefined) {
          requireData(Array.isArray(elapsed.targetKeys) && elapsed.targetKeys.length > 0 &&
            elapsed.targetKeys.length === elapsed.names.length && elapsed.targetKeys.every(text) &&
            new Set(elapsed.targetKeys).size === elapsed.targetKeys.length);
        }
        requireData(["auto", "pending", "user", "cancelled"].includes(elapsed.mode));
        validateTargets(elapsed.entryIds);
        if (elapsed.mode === "user" || elapsed.mode === "cancelled") {
          requireData(decision && decision.entryIds.length === elapsed.entryIds.length &&
            decision.entryIds.every(id => elapsed.entryIds.includes(id)));
        } else requireData(decision === undefined);
        if (["pending", "cancelled"].includes(elapsed.mode)) requireData(elapsed.entryIds.length === 0);
        else requireData(elapsed.entryIds.length > 0);
        if (elapsed.mode === "auto") {
          requireData(elapsed.targetKeys && elapsed.entryIds.every(id => elapsed.targetKeys.includes(boundSpeakers.get(id))));
        }
      }

      function validateClaims(unit) {
        requireData(Array.isArray(unit.claims));
        const proofs = new Set();
        for (const claim of unit.claims) {
          requireData(claim && bindingOwners.get(claim.entryId) === null &&
            ["name", "fact", "change"].includes(claim.kind));
          requireData(text(claim.label) && text(claim.value) &&
            text(claim.ruleId) && text(claim.sentence) && timestamp(claim.collectedAt));
          requireData((claim.speakerName === null || text(claim.speakerName)) &&
            (claim.from === undefined || (claim.kind === "change" && text(claim.from))));
          onlyFields(claim, ["entryId", "kind", "label", "value", "ruleId", "sentence",
            "speakerName", "collectedAt", "from"]);
          if (unit.utteranceId !== undefined) requireData(claim.speakerName === unit.speakerName);
          requireData(claim.kind !== "name" || claim.label === "이름");
          requireData(claim.kind !== "change" || ["직업", "소속"].includes(claim.label));
          const key = proofKey(claim, claim.entryId, claim.label, claim.kind === "name");
          requireData(!proofs.has(key));
          proofs.add(key);
          entriesWithClaims.add(claim.entryId);
        }
        return proofs;
      }

      for (const slot of timeline.slots) {
        requireData(slot && text(slot.slotId) && !slots.has(slot.slotId) &&
          ordinal(slot.order) && !orders.has(slot.order) && ordinal(slot.eventVersion) &&
          eventIds.has(slot.eventId) && !latestEvents.has(slot.eventId));
        requireData(typeof slot.deleted === "boolean" && Array.isArray(slot.claims) && Array.isArray(slot.candidates));
        requireData(!messages.has(slot.slotId));
        const fields = ["slotId", "order", "eventVersion", "eventId", "deleted", "candidates",
          "claims", "candidateId", "version"];
        if (room.schemaVersion >= 4) fields.push("elapsed");
        if (room.schemaVersion >= 5) fields.push("utterances");
        onlyFields(slot, fields);
        const candidates = new Map();
        for (const candidate of slot.candidates) {
          validateCandidate(candidate);
          requireData(!candidates.has(candidate.candidateId));
          candidates.set(candidate.candidateId, candidate);
        }
        const current = candidates.get(slot.candidateId);
        if (slot.deleted) {
          requireData(slot.claims.length === 0 && slot.candidateId === undefined && slot.version === undefined &&
            slot.elapsed === undefined && slot.utterances === undefined);
          if (room.schemaVersion >= 5) {
            requireData(slot.candidates.every(candidate => !candidate.decision && !candidate.decisions?.length));
          }
        } else requireData(current && current.version === slot.version);

        const sources = new Map();
        if (slot.utterances === undefined) {
          requireData(current?.utteranceIds === undefined);
          validateElapsed(slot.elapsed, current?.decision);
          sources.set(undefined, { unit: slot, proofs: validateClaims(slot) });
        } else {
          requireData(slot.claims.length === 0 && slot.elapsed === undefined && Array.isArray(slot.utterances) &&
            current?.utteranceIds && slot.utterances.length === current.utteranceIds.length);
          const decisions = new Map((current.decisions ?? []).map(item => [item.utteranceId, item]));
          for (const [index, unit] of slot.utterances.entries()) {
            onlyFields(unit, ["utteranceId", "order", "speakerName", "speakerRole", "speakerKey", "claims", "elapsed"]);
            requireData(unit.utteranceId === current.utteranceIds[index] && unit.order === index + 1 &&
              ["character", "narrator"].includes(unit.speakerRole) &&
              (text(unit.speakerName) || (unit.speakerRole === "narrator" && unit.speakerName === null)) &&
              (unit.speakerKey === undefined || text(unit.speakerKey)));
            validateElapsed(unit.elapsed, decisions.get(unit.utteranceId));
            if (unit.elapsed) requireData(unit.speakerRole === "narrator" && unit.speakerName === unit.elapsed.speakerName);
            sources.set(unit.utteranceId, { unit, proofs: validateClaims(unit) });
          }
        }
        sourcesBySlot.set(slot.slotId, sources);
        orders.add(slot.order);
        latestEvents.add(slot.eventId);
        slots.set(slot.slotId, slot);
      }
    } else requireData(room.timeline === undefined);
    for (const entry of room.entries) {
      requireData(entry && text(entry.name) && Array.isArray(entry.details));
      requireData(entry.appearanceMissing === undefined || entry.appearanceMissing === true);
      if (entry.appearanceMissing) {
        requireData(room.schemaVersion >= 3 && (entry.nameSource === "auto" || entry.nameEditedAt !== undefined));
      }
      validateSource(entry.nameSource, entry.nameEvidence, entry.id, "이름", entry.name, true, entry.appearanceMissing);
      validateManualEdit(entry.nameSource, entry.nameEditedAt, entry.collectedName);
      if (entry.speakerKey !== undefined) {
        requireData(room.schemaVersion >= 2 && text(entry.speakerKey) && !speakerKeys.has(entry.speakerKey));
        requireData(entry.nameSource === "auto" || entry.nameEditedAt !== undefined);
        speakerKeys.add(entry.speakerKey);
      }
      if (boundSpeakers.has(entry.id)) requireData(entry.speakerKey === boundSpeakers.get(entry.id));
      requireData(timestamp(entry.createdAt) && timestamp(entry.updatedAt));
      reserve(entry.id);
      storedOwners.set(entry.id, null);
      for (const item of entry.details) {
        requireData(item && text(item.label) && text(item.value));
        validateSource(item.source, item.evidence, entry.id, item.label, item.value);
        if (item.history !== undefined) {
          requireData(room.schemaVersion >= 3 && item.source === "auto" && Array.isArray(item.history));
          for (const step of item.history) {
            requireData(step && text(step.value));
            onlyFields(step, ["value", "evidence"]);
            validateSource("auto", step.evidence, entry.id, item.label, step.value);
          }
        }
        if (room.schemaVersion >= 4 && item.source === "auto" && item.label === "나이") validateAgeHistory(item);
        validateManualEdit(item.source, item.manualEditedAt, item.collectedLabel);
        requireData(timestamp(item.createdAt) && timestamp(item.updatedAt));
        reserve(item.id);
        storedOwners.set(item.id, entry.id);
      }
    }
    for (const mark of room.tombstones) {
      requireData(mark && timestamp(mark.deletedAt));
      requireData(mark.kind === "entry" || (mark.kind === "detail" && text(mark.entryId)));
      if (room.schemaVersion >= 3) {
        const fields = mark.kind === "entry" ? ["name", "manualName", "speakerKey"] : ["label", "manualLabel"];
        requireData(fields.every(field => mark[field] === undefined || text(mark[field])));
        if (mark.kind === "entry") requireData(!entriesWithClaims.has(mark.id) && !elapsedTargets.has(mark.id));
      }
      reserve(mark.id);
      storedOwners.set(mark.id, mark.kind === "entry" ? null : mark.entryId);
    }
    // A projected-out automatic record can return on a later valid selection.
    for (const [id, owner] of bindingOwners) {
      requireData(!storedOwners.has(id) || storedOwners.get(id) === owner);
      ids.add(id);
    }
    return ids;
  }

  function normalize(draft, previous) {
    const name = draft.name.trim();
    if (!name) throw new ValidationError("개체 이름을 입력해 주세요.", "name");

    const details = [];
    const seen = new Set();
    for (const [row, item] of (draft.details ?? []).entries()) {
      const label = item.label.trim();
      const value = item.value.trim();
      if (!label && !value) continue;
      if (!label) throw new ValidationError("세부 정보의 항목명을 입력해 주세요.", "label", row);
      if (!value) throw new ValidationError("세부 정보의 내용을 입력해 주세요.", "value", row);
      if (item.id != null) {
        if (!previous.has(item.id) || seen.has(item.id)) {
          throw new ValidationError("기존 항목의 ID를 확인할 수 없습니다.", "label", row);
        }
        seen.add(item.id);
      }
      details.push({ id: item.id, label, value });
    }
    return { name, details };
  }

  function createMemoryStore(snapshot = emptyRoom("memory")) {
    const room = structuredClone(snapshot);
    const occupied = validateRoom(room, room?.roomId);
    const entries = new Map(room.entries.map(entry => [entry.id, entry]));
    function allocateId() {
      let id;
      do { id = crypto.randomUUID(); } while (occupied.has(id));
      occupied.add(id);
      return id;
    }

    function markDetailDeleted(entryId, item, deletedAt, remaining) {
      const mark = { kind: "detail", id: item.id, entryId, deletedAt };
      if (room.schemaVersion >= 3) {
        mark.label = item.collectedLabel ?? item.label;
        if (item.label !== mark.label) mark.manualLabel = item.label;
        if (remaining) {
          const labels = new Set([mark.label, mark.manualLabel].filter(Boolean));
          // A deleted manual namesake does not invalidate the surviving detail's own proof.
          for (const survivor of remaining) {
            labels.delete(survivor.label);
            labels.delete(survivor.collectedLabel);
          }
          for (const slot of room.timeline.slots) {
            for (const unit of slot.utterances ?? [slot]) {
              unit.claims = unit.claims.filter(claim => claim.entryId !== entryId ||
                claim.kind === "name" || !labels.has(claim.label));
            }
          }
        }
      }
      room.tombstones.push(mark);
    }

    function put(draft, old) {
      const previous = new Map(old?.details.map(item => [item.id, item]));
      const data = normalize(draft, previous);
      const now = new Date().toISOString();
      const id = old?.id ?? allocateId();
      const details = data.details.map(({ id: detailId, label, value }) => {
        const item = previous.get(detailId);
        if (item) {
          previous.delete(detailId);
          if (item.label === label && item.value === value) return item;
          const edited = { ...item, label, value, source: "manual", updatedAt: now };
          if (item.source === "auto" || item.manualEditedAt) {
            delete edited.evidence;
            delete edited.history;
            edited.collectedLabel = item.collectedLabel ?? item.label;
            edited.manualEditedAt = now;
          }
          return edited;
        }
        return { id: allocateId(), label, value, source: "manual", createdAt: now, updatedAt: now };
      });
      if (old && data.name === old.name && details.length === old.details.length &&
          details.every((item, index) => item === old.details[index])) return id;
      for (const removed of previous.values()) markDetailDeleted(id, removed, now, details);
      const entry = { ...old, id, name: data.name, nameSource: old?.nameSource ?? "manual", details,
        createdAt: old?.createdAt ?? now, updatedAt: now };
      if (old && old.name !== entry.name && (old.nameSource === "auto" || old.nameEditedAt)) {
        delete entry.nameEvidence;
        entry.nameSource = "manual";
        entry.collectedName = old.collectedName ?? old.name;
        entry.nameEditedAt = now;
      }
      entries.set(id, entry);
      return id;
    }

    function currentSnapshot() {
      return structuredClone({ ...room, entries: [...entries.values()] });
    }

    return {
      get revision() { return room.revision; },
      get savedAt() { return room.savedAt; },
      list() {
        return structuredClone([...entries.values()]);
      },
      get(id) {
        return structuredClone(entries.get(id));
      },
      hasEvent(id) {
        return room.timeline?.eventIds.includes(id) ?? false;
      },
      listElapsed() {
        return room.schemaVersion >= 4 ? window.ZetaJournal.listElapsed(currentSnapshot()) : [];
      },
      add(draft) {
        return put(draft);
      },
      update(id, draft) {
        if (!entries.has(id)) throw new Error("개체를 찾을 수 없습니다.");
        put(draft, entries.get(id));
      },
      remove(id) {
        const entry = entries.get(id);
        if (!entry) return false;
        const deletedAt = new Date().toISOString();
        for (const item of entry.details) markDetailDeleted(id, item, deletedAt);
        const mark = { kind: "entry", id, deletedAt };
        if (room.schemaVersion >= 3) {
          mark.name = entry.collectedName ?? entry.name;
          if (entry.name !== mark.name) mark.manualName = entry.name;
          if (entry.speakerKey !== undefined) mark.speakerKey = entry.speakerKey;
          for (const slot of room.timeline.slots) {
            for (const unit of slot.utterances ?? [slot]) {
              unit.claims = unit.claims.filter(claim => claim.entryId !== id);
              if (unit.elapsed?.entryIds.includes(id)) {
                unit.elapsed.entryIds = unit.elapsed.entryIds.filter(target => target !== id);
                if (!unit.elapsed.entryIds.length) {
                  unit.elapsed.mode = unit.elapsed.mode === "user" ? "cancelled" : "pending";
                }
              }
            }
            for (const candidate of slot.candidates) {
              const decisions = candidate.decisions ?? (candidate.decision ? [candidate.decision] : []);
              for (const decision of decisions) {
                decision.entryIds = decision.entryIds.filter(target => target !== id);
              }
            }
          }
        }
        room.tombstones.push(mark);
        return entries.delete(id);
      },
      snapshot: currentSnapshot
    };
  }

  function createRoomSession(storage, initial, { timeline = false, age = false } = {}) {
    let committed = createMemoryStore(initial);
    const roomId = initial.roomId;
    async function persist(snapshot, expectedRevision) {
      let saved;
      try {
        saved = await storage.saveRoom(roomId, snapshot, expectedRevision);
      } catch (error) {
        if (["conflict", "format", "context"].includes(error.code)) throw error;
        // A rejected reply can arrive after the local transaction committed.
        // Only adopt our exact proposed room at the immediately following revision.
        const latest = await storage.loadRoom(roomId);
        if (latest.revision === expectedRevision) throw error;
        const proposed = {...snapshot, revision:expectedRevision + 1, savedAt:latest.savedAt};
        if (latest.revision !== proposed.revision || JSON.stringify(latest) !== JSON.stringify(proposed)) {
          throw new RoomConflictError();
        }
        saved = latest;
      }
      committed = createMemoryStore(saved);
    }
    function writableRoom(base) {
      if (age && base.schemaVersion < 4) return ensureAgeRoom(base);
      if (timeline && base.schemaVersion < 3) return ensureTimelineRoom(base);
      return base;
    }
    async function applyAnalysis(analyze, input, prepare = false) {
      // Fingerprinting can yield. Persist only against the revision that was analyzed.
      const base = committed.snapshot();
      const { snapshot, changed, results } = await analyze(prepare ? writableRoom(base) : base, input);
      if (changed) {
        await persist(snapshot, base.revision);
      } else {
        const latest = await storage.loadRoom(roomId);
        if (latest.revision !== base.revision) throw new RoomConflictError();
      }
      return { changed, results };
    }
    return {
      list: () => committed.list(),
      get: id => committed.get(id),
      hasEvent: id => committed.hasEvent(id),
      listElapsed: () => committed.listElapsed(),
      get revision() { return committed.revision; },
      get savedAt() { return committed.savedAt; },
      async commit(mutate) {
        const base = committed.snapshot();
        const candidate = createMemoryStore(writableRoom(base));
        const result = mutate(candidate);
        const edited = candidate.snapshot();
        const next = edited.schemaVersion >= 4 ? window.ZetaJournal.reprojectAges(edited) : edited;
        await persist(next, base.revision);
        return result;
      },
      collect(message) {
        return applyAnalysis(window.ZetaJournal.analyzeMessage, message, age);
      },
      applyEvent(event) {
        return applyAnalysis(window.ZetaJournal.analyzeEvent, event, true);
      },
      applyAgeDecision(decision) {
        return applyAnalysis(window.ZetaJournal.analyzeAgeDecision, decision);
      }
    };
  }

  window.ZetaJournal = { createMemoryStore, createRoomSession, emptyRoom, validateRoom, ensureTimelineRoom, ensureAgeRoom,
    ValidationError, RoomFormatError, RoomConflictError };
})();
