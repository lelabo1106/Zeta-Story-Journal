(() => {
  "use strict";

  const matchesLabel = item => item.label === "나이" || item.collectedLabel === "나이";

  function numericAge(value) {
    if (typeof value !== "string" || !/^(?:0|[1-9]\d*)세$/u.test(value)) return null;
    const age = Number(value.slice(0, -1));
    return Number.isSafeInteger(age) ? age : null;
  }

  function namesAt(room, position) {
    const names = new Map();
    for (const unit of room.timeline.slots.flatMap(JournalPositions.parts).sort(JournalPositions.compare)) {
      if (JournalPositions.compare(unit, position) >= 0) break;
      for (const claim of unit.claims) {
        if (claim.kind === "name") names.set(claim.entryId, claim.value);
      }
    }
    return names;
  }

  function eligibleEntries(room, slot, records, resolveDetail) {
    const names = namesAt(room, slot);
    const entries = room.timeline.bindings.flatMap(binding => {
      const [kind, key] = JSON.parse(binding.identity);
      if (room.tombstones.some(mark => mark.kind === "entry" && mark.id === binding.entryId)) return [];
      return [room.entries.find(entry => entry.id === binding.entryId) ??
        { id: binding.entryId, speakerKey: kind === "speaker" ? key : undefined, details: [] }];
    });
    return entries.filter(entry => {
      if (!names.has(entry.id)) return false;
      if (slot.elapsed.names.length && !slot.elapsed.names.includes(names.get(entry.id))) return false;
      if (room.tombstones.some(mark => mark.kind === "detail" && mark.entryId === entry.id &&
          (!mark.label || matchesLabel(mark) || mark.manualLabel === "나이"))) return false;
      const matching = entry.details.filter(matchesLabel);
      if (matching.length > 1 || matching[0]?.source === "manual") return false;
      const prior = (records.get(entry.id) ?? []).filter(record =>
        record.claim.label === "나이" && JournalPositions.compare(record.proof, slot) < 0);
      const { current, ageCanAdvance } = resolveDetail(matching[0], prior, () => {});
      const age = numericAge(current?.value);
      return ageCanAdvance && age !== null && Number.isSafeInteger(age + slot.elapsed.years);
    });
  }

  function selectAutomatic(room, slot, eligible) {
    const { names } = slot.elapsed;
    if (new Set(names).size !== names.length) return [];
    const known = namesAt(room, slot);
    const ids = [];
    for (const [i, name] of names.entries()) {
      // Include other historical appearances even if their ages are unknown.
      if ([...known.values()].filter(value => value === name).length !== 1) continue;
      const entry = eligible.find(item => item.speakerKey === slot.elapsed.targetKeys[i] && known.get(item.id) === name);
      if (entry && !ids.includes(entry.id)) ids.push(entry.id);
    }
    return ids;
  }

  function updateScope(room, slot, records, resolveDetail) {
    const elapsed = slot.elapsed;
    if (elapsed.targetKeys && (elapsed.mode === "auto" || elapsed.mode === "pending")) {
      elapsed.entryIds = selectAutomatic(room, slot, eligibleEntries(room, slot, records, resolveDetail));
      elapsed.mode = elapsed.entryIds.length ? "auto" : "pending";
    }
  }

  function capture(room, slot, event, candidate, now, report) {
    if (room.schemaVersion < 4 || event.speakerRole !== "narrator") return false;
    const passage = window.ZetaJournal.readElapsed(event.text);
    if (!passage) return false;
    if (event.ageProgressionConfirmed === false) {
      report("held", "이 장면에 일반적인 나이 증가를 적용할 수 없다고 확인되어 보류했습니다.");
      return true;
    }
    slot.elapsed = { ...passage, speakerName: event.speakerName?.trim() || null,
      collectedAt: now, mode: "pending", entryIds: [] };
    if (event.ageProgressionConfirmed === true && passage.names.length && event.targetKeys?.length === passage.names.length) {
      slot.elapsed.targetKeys = [...event.targetKeys];
    }
    if (candidate.decision) {
      slot.elapsed.entryIds = [...candidate.decision.entryIds];
      slot.elapsed.mode = slot.elapsed.entryIds.length ? "user" : "cancelled";
    }
    if (slot.elapsed.mode === "cancelled") report("held", "사용자가 이 시간 경과의 적용을 취소했습니다.");
    return true;
  }

  function addRecords(room, slot, records, resolveDetail) {
    const elapsed = slot.elapsed;
    if (!elapsed || elapsed.mode === "cancelled") return;
    const applications = new Map(elapsed.entryIds.map(id => [id, "elapsed"]));
    if (elapsed.mode === "user") {
      const eligible = eligibleEntries(room, slot, records, resolveDetail);
      for (const id of elapsed.entryIds) {
        if (!eligible.some(entry => entry.id === id)) applications.set(id, "pendingTime");
      }
    }
    if (elapsed.mode === "pending" || (elapsed.mode === "auto" && elapsed.entryIds.length < elapsed.names.length)) {
      const known = namesAt(room, slot);
      for (const [id, name] of known) {
        if (!applications.has(id) && (!elapsed.names.length || elapsed.names.includes(name))) {
          applications.set(id, "pendingTime");
        }
      }
    }
    for (const [entryId, kind] of applications) {
      const claim = { entryId, label: "나이", kind };
      const proof = { roomId: room.roomId, messageId: slot.slotId, slotId: slot.slotId, candidateId: slot.candidateId,
        version: slot.version, order: slot.order, ruleId: elapsed.ruleId, sentence: elapsed.sentence,
        speakerName: elapsed.speakerName, ...JournalPositions.attribution(slot),
        collectedAt: elapsed.collectedAt, years: elapsed.years, mode: elapsed.mode };
      if (!records.has(entryId)) records.set(entryId, []);
      records.get(entryId).push({ claim, proof });
    }
  }

  window.ZetaJournal.age = { numericAge, eligibleEntries, capture, updateScope, addRecords };
})();
