(() => {
  "use strict";

  const nonempty = value => typeof value === "string" && value.trim().length > 0;

  async function fingerprint(message) {
    // Preserve the exact text and attribution. A changed speaker is as significant as changed text.
    const parts = [message.text, message.speakerRole, message.speakerName ?? null, message.speakerKey ?? null];
    const bytes = new TextEncoder().encode(JSON.stringify(parts));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function checkInput(roomId, message) {
    if (!message || message.roomId !== roomId) return "현재 방과 메시지의 대화방 ID가 일치하지 않습니다.";
    if (["slotId", "candidateId", "composition", "utterances", "eventVersion", "utteranceId"].some(key => Object.hasOwn(message, key)) ||
        ["select", "edit", "delete"].includes(message.type)) {
      return "후보나 발화의 변경에는 스토리 변경 이벤트가 필요합니다.";
    }
    if (!nonempty(message.messageId) || !nonempty(message.text)) return "메시지 ID나 본문을 확인할 수 없습니다.";
    if (message.isSelected !== true || message.isComplete !== true || message.isPreview !== false) {
      return "선택과 생성 완료가 확인된 일반 답변만 수집합니다.";
    }
    for (const flag of ["isEdited", "isRegenerated"]) {
      if (Object.hasOwn(message, flag) && message[flag] !== false) return "수정·재생성 여부가 불분명하거나 재검토가 필요한 메시지입니다.";
    }
    if (!["character", "narrator"].includes(message.speakerRole)) return "등장 개체 또는 내레이션으로 확인된 메시지만 분석합니다.";
    if (message.speakerRole === "character" && !nonempty(message.speakerName)) return "등장 개체의 화자 이름이 없습니다.";
    if (message.speakerName != null && typeof message.speakerName !== "string") return "화자 이름의 형식을 확인할 수 없습니다.";
    if (message.speakerKey != null && !nonempty(message.speakerKey)) return "제공된 화자 식별자가 올바르지 않습니다.";
    return null;
  }

  async function analyzeMessage(snapshot, input) {
    const message = input && { ...input };
    const unchanged = (status, text) => ({ snapshot, changed: false, results: [{ status, text }] });
    if (snapshot.schemaVersion >= 3) return unchanged("held", "스토리 갱신에는 위치와 버전을 확인한 변경 이벤트가 필요합니다.");
    const reason = checkInput(snapshot.roomId, message);
    if (reason) return unchanged("held", reason);
    const room = structuredClone(snapshot);
    const hash = await fingerprint(message);
    const previous = room.processedMessages?.find(item => item.messageId === message.messageId);
    if (previous) {
      return previous.fingerprint === hash
        ? unchanged("duplicate", "이미 분석한 메시지입니다.")
        : unchanged("held", "처리한 메시지 ID의 본문 또는 화자 정보가 달라졌습니다.");
    }

    const occupied = window.ZetaJournal.validateRoom(room, room.roomId);
    room.schemaVersion = 2;
    room.processedMessages ??= [];
    room.processedMessages.push({ messageId: message.messageId, fingerprint: hash });
    const results = [];
    const report = (status, text) => results.push({ status, text });
    const now = new Date().toISOString();
    const speakerName = message.speakerName?.trim() || null;
    const deletedEntry = room.tombstones.some(mark => mark.kind === "entry");
    const introduced = new Set();

    function newId() {
      let id;
      do { id = crypto.randomUUID(); } while (occupied.has(id));
      occupied.add(id);
      return id;
    }
    function evidence(ruleId, sentence) {
      return { roomId: room.roomId, messageId: message.messageId, speakerName, sentence, ruleId, collectedAt: now };
    }
    function namesakes(name) {
      return room.entries.filter(entry => entry.name === name || entry.collectedName === name);
    }
    function newEntry(name, speakerKey, proof) {
      if (deletedEntry) {
        report("held", name + "의 재등록 여부를 기존 삭제 기록으로 판단할 수 없습니다.");
        return null;
      }
      const entry = { id: newId(), name, nameSource: "auto", nameEvidence: [proof],
        details: [], createdAt: now, updatedAt: now };
      if (speakerKey != null) entry.speakerKey = speakerKey;
      room.entries.push(entry);
      introduced.add(entry.id);
      report("registered", name + " 개체를 등록했습니다.");
      return entry;
    }
    function resolveSpeaker() {
      const key = message.speakerKey;
      const known = key == null ? null : room.entries.find(entry => entry.speakerKey === key);
      if (known) {
        if (known.name !== speakerName) report("conflict", "같은 화자 ID의 도감 이름 " + known.name + "을 유지합니다.");
        else {
          if (known.nameSource === "auto") known.nameEvidence.push(evidence("name.speaker", "화자: " + speakerName));
          report("duplicate", speakerName + "의 기존 화자 ID를 확인했습니다.");
        }
        return known;
      }
      const matches = namesakes(speakerName);
      if (matches.length && (key == null || matches.some(entry => !entry.speakerKey))) {
        report("held", speakerName + "과 이름이 같은 기록이 있지만 동일 개체인지 확인할 수 없습니다.");
        return null;
      }
      return newEntry(speakerName, key, evidence("name.speaker", "화자: " + speakerName));
    }
    const speaker = message.speakerRole === "character" ? resolveSpeaker() : null;
    const statements = window.ZetaJournal.readStatements(message.text);
    if (!statements.length) report("unsupported", "본문 전체가 지원하는 단정형 문장으로 구성되지 않았습니다.");
    if (statements[0]?.kind === "uncertain") report("held", statements[0].reason);
    const introductions = new Map();
    const referentNames = new Map();
    const ambiguousNames = new Set();
    for (const item of statements.filter(item => item.kind === "name")) {
      const first = introductions.get(item.name);
      if (first && first.referent !== item.referent) ambiguousNames.add(item.name);
      if (!first) introductions.set(item.name, item);
      const otherName = referentNames.get(item.referent);
      if (otherName && otherName !== item.name) {
        ambiguousNames.add(otherName);
        ambiguousNames.add(item.name);
      }
      referentNames.set(item.referent, item.name);
    }
    if (introductions.size > 1 && (referentNames.has("개체") || referentNames.has("label"))) {
      for (const name of introductions.keys()) ambiguousNames.add(name);
    }
    for (const item of introductions.values()) {
      if (ambiguousNames.has(item.name) || namesakes(item.name).length) {
        ambiguousNames.add(item.name);
        report("held", item.name + "의 이름 소개가 가리키는 개체를 구분할 수 없습니다.");
      } else newEntry(item.name, null, evidence(item.ruleId, item.sentence));
    }

    function target(subject) {
      if (subject === null) return speaker;
      if (subject === speakerName && message.speakerRole === "character" && !speaker) return null;
      const matches = namesakes(subject);
      if (ambiguousNames.has(subject) || matches.length !== 1) return null;
      const entry = matches[0];
      if (subject !== entry.name) return null;
      if (introduced.has(entry.id) || entry === speaker) return entry;
      if (!deletedEntry && entry.speakerKey && entry.nameSource === "auto") return entry;
      return null;
    }

    // Resolve all subjects before writing facts. Opposing assertions in one body must not
    // become a write followed by a conflict simply because one sentence came first.
    const groups = new Map();
    for (const fact of statements.filter(item => item.kind === "fact")) {
      const entry = target(fact.subject);
      if (!entry) {
        report("held", (fact.subject ?? "1인칭 화자") + "의 " + fact.label + " 정보를 연결할 개체가 확실하지 않습니다.");
        continue;
      }
      const groupKey = JSON.stringify([entry.id, fact.label]);
      if (!groups.has(groupKey)) groups.set(groupKey, { entry, facts: [] });
      groups.get(groupKey).facts.push(fact);
    }
    for (const { entry, facts } of groups.values()) {
      const { label, value } = facts[0];
      const subjectLabel = entry.name + " · " + label;
      if (facts.some(fact => fact.value !== value)) {
        report("conflict", subjectLabel + "에 대해 한 메시지 안에 서로 다른 값이 있습니다.");
        continue;
      }
      const existing = entry.details.filter(item => item.label === label || item.collectedLabel === label);
      if (existing.length > 1 || existing.some(item => item.label !== label || item.value !== value)) {
        report("conflict", subjectLabel + "의 기존 항목을 유지합니다. 수집 후보는 " + value + "입니다.");
        continue;
      }
      let detail = existing[0];
      if (detail?.source === "manual") {
        report("duplicate", subjectLabel + "의 같은 수동 입력값을 유지합니다.");
        continue;
      }
      if (!detail) {
        if (room.tombstones.some(mark => mark.kind === "detail" && mark.entryId === entry.id)) {
          report("held", subjectLabel + "이 삭제한 세부 항목과 같은지 확인할 수 없습니다.");
          continue;
        }
        detail = { id: newId(), label, value, source: "auto", evidence: [], createdAt: now, updatedAt: now };
        entry.details.push(detail);
        entry.updatedAt = now;
        report("registered", subjectLabel + "에 다음 값을 등록했습니다. " + value);
      } else report("duplicate", subjectLabel + "의 같은 값에 이번 메시지의 근거를 연결했습니다.");
      for (const fact of facts) {
        if (!detail.evidence.some(item => item.messageId === message.messageId &&
            item.ruleId === fact.ruleId && item.sentence === fact.sentence)) {
          detail.evidence.push(evidence(fact.ruleId, fact.sentence));
        }
      }
    }
    return { snapshot: room, changed: true, results };
  }

  window.ZetaJournal.analyzeMessage = analyzeMessage;
  window.ZetaJournal.checkMessageInput = checkInput;
})();
