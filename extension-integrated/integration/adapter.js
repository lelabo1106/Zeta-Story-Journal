// No production caller supplies a trusted event source. Trust is an out-of-band
// object-identity check, never a source label or boolean from the incoming payload.
const JournalInput = (() => {
  const held = reason => ({kind:"held", reason});
  function context(message, session, generation, tabId, windowId) {
    if (message?.type !== "context" || !session || message.session !== session ||
        message.generation !== generation || !Number.isSafeInteger(generation) || generation < 1 ||
        message.tabId !== tabId || message.windowId !== windowId || !message.documentId ||
        typeof message.roomId !== "string" || !message.roomId.trim()) return null;
    const {roomId, documentId} = message;
    return Object.freeze({roomId, documentId, session, generation, tabId, windowId});
  }
  function inspect(input) {
    if (input?.type === "result" && input.result && Number.isInteger(input.result.selected) &&
        typeof input.result.body === "string") return {kind:"diagnostic", reason:"수동 읽기 표본입니다."};
    return held("실서비스 자동 수집은 비활성화되어 있습니다.");
  }
  function createAdapter(getContext, isTrusted = () => false) {
    return async function route(envelope, engine) {
      if (envelope?.type === "result") return inspect(envelope);
      if (!envelope || !isTrusted(envelope)) return held("확인된 입력 출처가 없습니다.");
      const active = getContext();
      const input = envelope.input;
      if (!active || envelope.session !== active.session || envelope.generation !== active.generation ||
          input?.roomId !== active.roomId) return held("현재 대화방 연결과 일치하지 않습니다.");
      const slotDeletion = envelope.contract === "timeline" && input.type === "delete";
      if (envelope.completeObservation !== true || (!slotDeletion && envelope.fullText !== true)) {
        return held("전체 본문 또는 사건의 관측 범위가 미확인입니다.");
      }
      const rules = window.ZetaJournal;
      if (envelope.contract === "timeline") {
        const reason = rules.validateEvent({roomId:active.roomId, schemaVersion:5}, input);
        if (reason) return held(reason);
        return engine.applyEvent(input);
      }
      if (envelope.contract === "legacy") {
        const reason = rules.checkMessageInput(active.roomId, input);
        if (reason) return held(reason);
        return engine.collect(input);
      }
      return held("지원하는 수집 입력 형식이 아닙니다.");
    };
  }
  return Object.freeze({context, inspect, createAdapter});
})();
