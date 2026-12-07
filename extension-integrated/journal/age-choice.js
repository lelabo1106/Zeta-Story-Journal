(() => {
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  window.ZetaJournal.mountAgeChoices = function(root, roomId, store, applyAgeDecision, report) {
    function refresh() {
      const proposals = store.listElapsed().filter(proposal => proposal.mode !== "auto" ||
        proposal.eligibleIds.some(id => !proposal.entryIds.includes(id)));
      const allEntries = store.list();
      const entries = new Map(allEntries.map(entry => [entry.id, entry]));
      const list = root;
      list.replaceChildren();
      root.hidden = proposals.length === 0;
      for (const proposal of proposals) {
        const form = element("form");
        form.className = "age-choice";
        form.dataset.slotId = proposal.slotId;
        if (proposal.utteranceId) form.dataset.utteranceId = proposal.utteranceId;
        const group = element("fieldset");
        const position = proposal.utteranceId ? " · " + proposal.utteranceOrder + "번째 발화" : "";
        group.append(element("legend", "대화 " + proposal.order + "번째" + position),
          element("p", proposal.sentence));
        const describe = entry => {
          const age = entry.details.find(item => item.label === "나이");
          const sameName = allEntries.some(other => other.id !== entry.id && other.name === entry.name);
          const parts = [entry.name];
          if (sameName) {
            parts.push("목록 " + (allEntries.indexOf(entry) + 1) + "번째");
            const detail = entry.details.find(item => item.label !== "나이");
            if (detail) parts.push(detail.label + " " + detail.value);
          }
          if (age) parts.push("현재 " + age.value);
          return parts.join(" · ");
        };
        let state = "이야기에서 이 기간만큼 나이가 늘어난 개체를 직접 선택하세요.";
        if (proposal.mode === "user" || proposal.mode === "auto") {
          const names = proposal.entryIds.map(id => entries.get(id)).filter(Boolean).map(describe);
          const scope = proposal.mode === "auto" ? "자동 적용 중인 대상" : "확정한 대상";
          state = scope + "은 " + (names.join(", ") || "없음") +
            "입니다. 계속 적용할 개체를 모두 골라 확정하세요. 적용을 취소하면 이 경과가 모든 대상에서 빠집니다.";
          const held = proposal.entryIds.filter(id => !proposal.eligibleIds.includes(id));
          if (held.length) {
            const labels = held.map(id => entries.get(id)?.name ?? "도감에 없는 개체");
            state += " 현재 나이 갱신이 보류된 대상은 " + labels.join(", ") + "입니다.";
          }
        } else if (proposal.mode === "cancelled") state = "적용을 취소했습니다. 적용하려면 대상을 선택하고 다시 확정하세요.";
        const help = element("p", state);
        help.className = "choice-help";
        group.append(help);
        const choices = proposal.eligibleIds.map(id => entries.get(id)).filter(Boolean);
        if (!choices.length) group.append(element("p", "현재 이 경과를 적용할 수 있는 개체가 없습니다."));
        for (const entry of choices) {
          const label = element("label");
          const input = element("input");
          input.type = "checkbox";
          input.name = "entryId";
          input.value = entry.id;
          label.append(input, document.createTextNode(describe(entry)));
          group.append(label);
        }
        const confirm = element("button", "선택한 대상에 적용");
        confirm.type = "submit";
        confirm.dataset.action = "confirm";
        confirm.disabled = true;
        const cancel = element("button", "경과 적용 취소");
        cancel.type = "button";
        cancel.dataset.action = "cancel";
        group.append(confirm, cancel);
        form.append(group);
        list.append(form);
        const chosen = () => [...form.querySelectorAll("input:checked")].map(input => input.value);
        form.addEventListener("change", () => { confirm.disabled = !chosen().length; });
        function decide(entryIds) {
          const { slotId, candidateId, version, eventVersion, expectedRevision } = proposal;
          return applyAgeDecision({
            roomId, slotId, candidateId, version, eventVersion, expectedRevision, entryIds,
            ...(proposal.utteranceId ? {utteranceId: proposal.utteranceId} : {})
          }, rows => { report(rows); refresh(); });
        }
        form.addEventListener("submit", event => {
          event.preventDefault();
          if (chosen().length) decide(chosen());
        });
        cancel.addEventListener("click", () => decide([]));
      }
    }

    refresh();
    return refresh;
  };
})();
