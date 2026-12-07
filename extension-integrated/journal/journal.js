(() => {
  "use strict";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function ornament(className, text) {
    const node = el("span", className, text);
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function button(text, className, onClick) {
    const node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function monogram(entry) {
    const first = [...entry.name][0];
    return ornament("monogram tone-" + (first.codePointAt(0) % 4), first);
  }

  function field(labelText, control) {
    const label = el("label", "field");
    label.append(el("span", "field-label", labelText), control);
    return label;
  }

  function sourceBadge(automatic) {
    return el("span", automatic ? "source-badge auto" : "source-badge", automatic ? "분석 기록" : "직접 수정");
  }

  function evidenceView(records, label) {
    const disclosure = el("details", "evidence");
    disclosure.append(el("summary", "", label + " 근거 보기 (" + records.length + ")"));
    const list = el("ul");
    for (const record of records) {
      const item = el("li");
      const position = record.slotId && "대화 " + record.order + "번째";
      const elapsed = record.years ? record.years + "년 경과 · " + (record.mode === "user" ? "대상 직접 확인" : "대상 자동 확인") : null;
      const utterance = record.utteranceId && record.utteranceOrder + "번째 발화";
      const role = {character:"등장인물", narrator:"내레이션"}[record.speakerRole];
      const meta = [elapsed, role, record.speakerName, position, utterance,
        new Date(record.collectedAt).toLocaleString("ko-KR")].filter(Boolean);
      item.append(el("p", "evidence-sentence", record.sentence), el("small", "", meta.join(" · ")));
      list.append(item);
    }
    disclosure.append(list);
    return disclosure;
  }

  function mountPanel({ panel, toggle, store, onReload, onChange, onClose, initiallyOpen = true }) {
    const header = el("header", "panel-header");
    const emblem = ornament("panel-emblem");
    emblem.append(ornament("book-glyph"));
    const closeButton = button("", "icon-button close-button", close);
    closeButton.setAttribute("aria-label", "도감 닫기");
    closeButton.title = "도감 닫기 (Esc)";
    closeButton.append(ornament("cross-icon"));
    header.append(emblem, el("h2", "", "개체 도감"), closeButton);

    const page = el("div", "panel-page");
    const footer = el("footer", "panel-footer");
    const saveStatus = el("span");
    saveStatus.setAttribute("role", "status");
    footer.append(ornament("session-dot"), saveStatus);
    const notice = el("div", "save-notice");
    notice.setAttribute("role", "alert");
    panel.replaceChildren(header, page, footer);
    toggle.setAttribute("aria-controls", panel.id);
    let returnOnEscape = null;
    let lastFocus = null;
    let mounted = true;
    let saving = false;
    let pendingCommit = Promise.resolve();
    let needsReload = false;
    let failedChange = false;
    let dirtyEditor = null;
    let captureEditor = null;
    let viewedEntryId = null;

    function updateSaveStatus(pendingLabel) {
      if (saving) saveStatus.textContent = pendingLabel || "저장하고 있습니다.";
      else if (store.savedAt) {
        saveStatus.textContent = "마지막 저장 · " + new Date(store.savedAt).toLocaleString("ko-KR");
      } else saveStatus.textContent = "이 브라우저에 대화방별로 저장됩니다.";
    }

    function setSaving(value, pendingLabel) {
      saving = value;
      page.inert = value;
      page.setAttribute("aria-busy", String(value));
      updateSaveStatus(pendingLabel);
    }

    async function runSave(operation, afterSave, retry, { onInvalid, onFailure, pendingLabel } = {}) {
      if (!mounted || saving || needsReload) return;
      notice.remove();
      setSaving(true, pendingLabel);
      let result;
      try {
        pendingCommit = operation();
        result = await pendingCommit;
      } catch (err) {
        if (!mounted) return;
        setSaving(false);
        if (err instanceof window.ZetaJournal.ValidationError && onInvalid) {
          onInvalid(err);
          return;
        }
        failedChange = true;
        needsReload = err.code === "conflict" || err.code === "format";
        let message = "저장 완료를 확인할 수 없습니다. 다시 시도해 주세요.";
        if (err.code === "conflict") message = "다른 탭이나 창에서 기록이 변경되었습니다. 최신 기록을 불러와 주세요.";
        if (err.code === "format") message = "이 대화방의 기록을 읽을 수 없어 변경 사항을 저장하지 못했습니다.";
        if (err.code === "context") message = "대화방 연결을 확인할 수 없습니다. 현재 방을 확인한 뒤 다시 시도해 주세요.";
        const action = needsReload
          ? button("최신 데이터 다시 불러오기", "btn secondary", onReload)
          : button("저장 다시 시도", "btn secondary", retry);
        notice.replaceChildren(el("p", "", message), action);
        footer.before(notice);
        onFailure?.(message);
        return;
      }
      if (!mounted) return;
      failedChange = false;
      setSaving(false);
      afterSave(result);
    }

    function saveChanges(mutate, afterSave, retry, onInvalid) {
      return runSave(() => store.commit(mutate), result => {
        afterSave(result);
        onChange?.();
      }, retry, { onInvalid });
    }

    function open(focus = true) {
      panel.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      toggle.setAttribute("aria-label", "개체 도감 닫기");
      if (focus) (panel.contains(lastFocus) ? lastFocus : closeButton).focus();
    }

    function close() {
      if (onClose) { onClose(); return; }
      lastFocus = panel.contains(document.activeElement) ? document.activeElement : null;
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "개체 도감 열기");
      toggle.focus();
    }

    function togglePanel() {
      if (panel.hidden) open();
      else close();
    }
    toggle.addEventListener("click", togglePanel);
    function onKeyDown(event) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || panel.hidden) return;
      if (!panel.contains(event.target) && event.target !== toggle && event.target !== document.body) return;
      event.preventDefault();
      if (returnOnEscape && !saving) returnOnEscape();
      else close();
    }
    document.addEventListener("keydown", onKeyDown);

    function screen(name) {
      returnOnEscape = null;
      dirtyEditor = null;
      captureEditor = null;
      viewedEntryId = null;
      failedChange = false;
      if (!needsReload) notice.remove();
      page.className = "panel-page screen-" + name;
      page.replaceChildren();
      page.scrollTop = 0;
      updateSaveStatus();
    }

    function back(text, action) {
      const node = button(text, "back-button", action);
      node.prepend(ornament("chevron left"));
      return node;
    }

    function title(text) {
      const node = el("h3", "page-title", text);
      node.tabIndex = -1;
      return node;
    }

    function showList(focus = true, selectedId) {
      screen("list");
      const entries = store.list();
      const bar = el("div", "list-toolbar");
      const heading = title("전체 개체");
      heading.append(el("span", "count", String(entries.length)));
      bar.append(heading);
      page.append(bar);
      let focusTarget = heading;
      if (entries.length) {
        const add = button("새 개체", "btn primary compact", () => showEditor());
        add.prepend(ornament("plus-icon"));
        bar.append(add);
        const list = el("ul", "entry-list");
        for (const entry of entries) {
          const item = el("li");
          const card = button("", "entry-card", () => showDetail(entry.id));
          const labels = el("span", "card-labels");
          labels.append(el("strong", "entry-name", entry.name),
            el("span", "entry-preview", entry.details[0]?.value ?? "세부 정보 없음"));
          card.append(monogram(entry), labels, ornament("chevron"));
          item.append(card);
          list.append(item);
          if (entry.id === selectedId) focusTarget = card;
        }
        page.append(list);
      } else {
        const empty = el("div", "empty-state");
        const artwork = ornament("index-art");
        artwork.append(ornament("index-back"), ornament("index-front", "✧"), ornament("index-star", "✦"));
        const add = button("첫 개체 등록", "btn primary", () => showEditor());
        add.prepend(ornament("plus-icon"));
        empty.append(artwork, el("h4", "", "아직 등록된 개체가 없어요"),
          el("p", "", "이야기에 등장한 이름과 특징을 기록해 보세요."), add);
        page.append(empty);
      }
      if (focus) focusTarget.focus();
    }

    function showDetail(id, focus = true) {
      const entry = store.get(id);
      if (!entry) return showList();
      screen("detail");
      viewedEntryId = id;
      const heading = title(entry.name);
      const identity = el("div", "identity");
      identity.append(monogram(entry), heading);
      if (entry.nameSource === "auto" || entry.nameEditedAt) identity.append(sourceBadge(entry.nameSource === "auto"));
      const caption = el("h4", "section-heading", "세부 정보");
      caption.append(el("span", "count", String(entry.details.length)));
      const values = el("dl", "details");
      for (const item of entry.details) {
        const term = el("dt", "", item.label);
        const description = el("dd");
        description.append(el("span", "fact-value", item.value));
        if (item.source === "auto" || item.manualEditedAt) term.append(sourceBadge(item.source === "auto"));
        if (item.source === "auto") {
          if (item.label === "나이" && item.history?.length) {
            const stages = [...item.history, item];
            const passages = stages.flatMap(stage => stage.evidence.filter(proof => proof.years));
            if (passages.length) {
              const calculation = el("details", "evidence age-calculation");
              calculation.append(el("summary", "", "나이 계산 보기"), el("p", "evidence-sentence",
                "기준 " + stages[0].value + " + " + passages.map(proof => proof.years + "년").join(" + ") + " = " + item.value));
              description.append(calculation);
            }
          }
          description.append(evidenceView(item.evidence, item.label));
          if (item.history?.length) {
            const history = el("details", "evidence fact-history");
            history.append(el("summary", "", "이전 값과 근거 (" + item.history.length + ")"));
            for (const stage of item.history) history.append(evidenceView(stage.evidence, stage.value));
            description.append(history);
          }
        }
        values.append(term, description);
      }
      const edit = button("수정", "btn secondary", () => showEditor(id));
      const remove = button("개체 삭제", "text-button danger-text", () => showDelete(id));
      const actions = el("div", "actions");
      actions.append(edit, remove);
      page.append(back("전체 목록", () => showList(true, id)), identity);
      if (entry.appearanceMissing) page.append(el("p", "subtle", "현재 추적할 수 있는 등장 근거가 없습니다. 직접 입력한 기록이 남아 있습니다."));
      if (entry.nameSource === "auto" && entry.nameEvidence.length) page.append(evidenceView(entry.nameEvidence, "이름"));
      page.append(caption,
        entry.details.length ? values : el("p", "subtle", "등록된 세부 정보가 없습니다."), actions);
      if (focus) heading.focus();
    }

    function showDelete(id) {
      const entry = store.get(id);
      if (!entry) return showList();
      screen("delete");
      const heading = title("개체를 삭제할까요?");
      const message = el("p", "confirm-message", "‘" + entry.name + "’의 이름과 세부 정보가 함께 삭제됩니다.");
      const cancel = button("취소", "btn secondary", () => showDetail(id));
      const confirmDelete = () => saveChanges(candidate => candidate.remove(id), () => {
        showList();
        saveStatus.textContent = "개체를 삭제했습니다.";
      }, confirmDelete);
      const remove = button("삭제 확인", "btn destructive", confirmDelete);
      const actions = el("div", "actions");
      actions.append(cancel, remove);
      page.append(heading, message, actions);
      returnOnEscape = () => showDetail(id);
      cancel.focus();
    }

    function showEditor(id, restored) {
      const entry = id ? store.get(id) : { name: "", details: [] };
      if (!entry) return showList();
      screen("edit");
      const cancel = () => id ? showDetail(id) : showList();
      const form = el("form", "entry-form");
      form.noValidate = true;
      const name = el("input");
      name.type = "text";
      name.required = true;
      name.autocomplete = "off";
      name.value = entry.name;
      name.placeholder = "이름을 입력하세요";
      const rows = el("div", "detail-rows");
      const error = el("p", "form-error");
      error.id = panel.id + "-error";
      error.setAttribute("role", "alert");
      let invalid = null;
      function clearError() {
        invalid?.removeAttribute("aria-invalid");
        invalid?.removeAttribute("aria-describedby");
        invalid = null;
        error.textContent = "";
      }
      form.addEventListener("input", clearError);

      function addRow(item = { label: "", value: "" }) {
        const row = el("fieldset", "detail-row");
        if (item.id) row.dataset.detailId = item.id;
        const label = el("input");
        label.type = "text";
        label.name = "label";
        label.value = item.label;
        label.placeholder = "예: 특징";
        const value = el("textarea");
        value.name = "value";
        value.rows = 2;
        value.value = item.value;
        value.placeholder = "내용을 입력하세요";
        const remove = button("항목 삭제", "row-remove", () => {
          const next = row.nextElementSibling ?? row.previousElementSibling;
          row.remove();
          clearError();
          (next?.querySelector("input") ?? addDetail).focus();
        });
        row.append(el("legend", "visually-hidden", "세부 정보 항목"), field("항목명", label), field("내용", value), remove);
        rows.append(row);
        return label;
      }
      function readDraft() {
        return {
          name: name.value,
          details: Array.from(rows.children, row => ({
            id: row.dataset.detailId,
            label: row.elements.namedItem("label").value,
            value: row.elements.namedItem("value").value
          }))
        };
      }
      const addDetail = button("항목 추가", "add-detail", () => addRow().focus());
      addDetail.prepend(ornament("plus-icon"));
      for (const item of entry.details) addRow(item);
      const original = JSON.stringify(readDraft());
      if (restored) {
        name.value = restored.name;
        rows.replaceChildren();
        for (const item of restored.details) addRow(item);
      }
      captureEditor = () => ({id, draft:readDraft()});
      dirtyEditor = () => JSON.stringify(readDraft()) !== original;
      const save = el("button", "btn primary", id ? "변경 저장" : "등록");
      save.type = "submit";
      const actions = el("div", "actions");
      actions.append(save, button("취소", "btn secondary", cancel));
      form.append(field("개체 이름 (필수)", name), el("h4", "section-heading", "세부 정보"),
        rows, addDetail, error, actions);
      form.addEventListener("submit", event => {
        event.preventDefault();
        clearError();
        const draft = readDraft();
        saveChanges(candidate => {
          if (!id) return candidate.add(draft);
          candidate.update(id, draft);
          return id;
        }, savedId => {
          showDetail(savedId);
          saveStatus.textContent = id ? "변경 사항을 저장했습니다." : "개체를 등록했습니다.";
        }, () => form.requestSubmit(), err => {
          invalid = err.field === "name" ? name : rows.children[err.row].elements.namedItem(err.field);
          error.textContent = err.message;
          invalid.closest("label").after(error);
          invalid.setAttribute("aria-invalid", "true");
          invalid.setAttribute("aria-describedby", error.id);
          invalid.focus();
        });
      });
      page.append(back(id ? "개체 상세" : "전체 목록", cancel), title(id ? "개체 수정" : "새 개체 등록"), form);
      name.focus();
    }

    showList(false);
    if (initiallyOpen) open(false);
    else {
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "개체 도감 열기");
    }
    function unmount() {
      mounted = false;
      document.removeEventListener("keydown", onKeyDown);
      toggle.removeEventListener("click", togglePanel);
      panel.replaceChildren();
    }
    unmount.hasUnsavedChanges = () => failedChange || Boolean(dirtyEditor?.());
    unmount.captureDraft = () => dirtyEditor?.() ? {...captureEditor(), revision:store.revision} : null;
    unmount.restoreDraft = ({id, draft}) => showEditor(id, draft);
    unmount.isSaving = () => saving;
    unmount.whenSaveSettles = () => pendingCommit.then(() => true, () => false);
    function applyInput(operation, report) {
      if (!mounted) return;
      if (saving || panel.getAttribute("aria-busy") === "true") {
        report([{ status: "held", text: "현재 작업이 끝난 뒤 다시 수집해 주세요." }]);
        return;
      }
      if (needsReload) {
        report([{ status: "error", text: "도감의 최신 데이터를 다시 불러온 뒤 수집해 주세요." }]);
        return;
      }
      if (page.matches(".screen-edit, .screen-delete")) {
        report([{ status: "held", text: "도감에서 진행 중인 편집이나 삭제를 마친 뒤 수집해 주세요." }]);
        return;
      }
      const retry = () => applyInput(operation, report);
      return runSave(operation, result => {
        if (result.changed) {
          if (viewedEntryId) showDetail(viewedEntryId, false);
          else showList(false);
          onChange?.();
        }
        report(result.results);
      }, retry, {
        onFailure: text => report([{ status: "error", text }]),
        pendingLabel: "도감의 근거와 저장 상태를 확인하고 있습니다."
      });
    }
    // A retry reuses the request received at this boundary, including its original revision.
    for (const method of ["collect", "applyEvent", "applyAgeDecision"]) {
      unmount[method] = (input, report) => {
        const request = structuredClone(input);
        return applyInput(() => store[method](request), report);
      };
    }
    return unmount;
  }

  window.ZetaJournal.mountPanel = mountPanel;
})();
