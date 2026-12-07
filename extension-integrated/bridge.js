// This endpoint belongs to one isolated document. Revisions contain no chat text.
function installDiagnosticEndpoint(role, inspect, prepareSample, readSample, diagnose) {
  const originalUrl = location.href;
  const sessions = new Map();
  const reloadReason = "문서의 경로가 바뀌었습니다. 대화방을 새로고침해 주세요.";
  const changedReason = "검사 중 화면이나 선택 답변이 변경되었습니다. 다시 검사해 주세요.";
  let requiresReload = false;
  let timer;

  function discardSample(session) {
    session.prepared = null;
    session.checkGeometry = null;
  }
  function invalidate(session, error) {
    if (session.invalid) return;
    session.invalid = true;
    discardSample(session);
    session.port.postMessage({ type: "invalid", reason: error.message, screen: error.screen });
  }
  function leaveDocument() {
    requiresReload = true;
    for (const session of sessions.values()) invalidate(session, new Error(reloadReason));
  }
  navigation.addEventListener("currententrychange", () => {
    if (role !== "main") {
      if (location.href !== originalUrl) leaveDocument();
      return;
    }
    for (const session of sessions.values()) {
      if (session.href !== location.href) invalidate(session, new Error("대화방 주소가 바뀌었습니다. 현재 방에서 연결을 다시 확인해 주세요."));
    }
  });
  window.addEventListener("pagehide", leaveDocument);

  function requireCurrentDocument(session) {
    if (session.invalid || !sessions.has(session.key)) throw new Error(changedReason);
    if (requiresReload || location.href !== session.href) throw new Error(reloadReason);
    if (document.visibilityState !== "visible" || document.prerendering) {
      throw new Error("현재 표시된 대화방에서 연결을 다시 확인해 주세요.");
    }
  }
  function check(session, changed = false) {
    let data;
    try {
      requireCurrentDocument(session);
      data = inspect(session);
    } catch (error) {
      invalidate(session, error);
      throw error;
    }

    const previous = session.screen;
    const screen = data.screen;
    const stateChanged = previous && (previous.state !== screen.state || previous.reason !== screen.reason);
    if (!changed && session.checkGeometry) {
      try { session.checkGeometry(); } catch { changed = true; }
    }
    session.screen = screen;
    if (changed || stateChanged) {
      discardSample(session);
      session.revision++;
      // Even a still-blocked screen may invalidate individual diagnostic findings.
      if (!previous || stateChanged || screen.state === "ready" || session.reportObserved) {
        session.reportObserved = false;
        session.port.postMessage({ type: "change", revision: session.revision, screen });
      }
    }
    return { ...data, revision: session.revision, documentStartedAt: performance.timeOrigin };
  }
  function scan(changed) {
    for (const session of sessions.values()) {
      if (session.invalid) continue;
      try {
        if (session.reportOnly) {
          requireCurrentDocument(session);
          if (changed) session.port.postMessage({type: "hostChanged", revision: ++session.revision});
        } else {
          check(session, changed);
        }
      } catch (error) { invalidate(session, error); }
    }
  }
  const changed = () => scan(true);
  const observer = new MutationObserver(changed);
  const events = ["resize", "scroll", "visibilitychange", "input", "toggle",
    "transitionrun", "transitionend", "transitioncancel", "animationstart", "animationend", "animationcancel"];
  function startWatching() {
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const event of events) window.addEventListener(event, changed, true);
    // CSSOM / Web Animations can change hit testing or geometry without a DOM mutation.
    timer = setInterval(() => scan(false), 500);
  }
  function stopWatching() {
    observer.disconnect();
    clearInterval(timer);
    for (const event of events) window.removeEventListener(event, changed, true);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message.role !== role) return;
    const key = message.key;
    if (typeof key !== "string") return;
    if (message.type === "open") {
      if (sessions.has(key)) return;
      if (message.reportOnly && role !== "main") return;
      if (role === "main" && message.expectedUrl !== location.href) return;
      if (role === "scene" && (!Number.isInteger(message.frameSlot) || message.frameSlot < 0 ||
          parent.frames[message.frameSlot] !== window)) return;
      const port = chrome.runtime.connect({ name: role + "/" + key });
      const session = { key, port, href: location.href, invalid: false, revision: 0, reportOnly: message.reportOnly === true };
      sessions.set(key, session);
      if (sessions.size === 1) startWatching();
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        sessions.delete(key);
        discardSample(session);
        if (!sessions.size) stopWatching();
      });
      // Chrome may retain the main document's committed URL across a same-
      // document navigation. The worker cross-checks it with this document.
      reply(role === "main" ? {opened: true, originalUrl} : {opened: true});
      return;
    }
    const session = sessions.get(key);
    if (!session) return;
    (async () => {
      if (session.reportOnly) {
        if (message.type !== "hostReport" && message.type !== "confirmHost") throw new Error(changedReason);
        requireCurrentDocument(session);
        const {rows, state} = diagnose(session, {state: "unknown"}, {linked: false});
        return { rows, state, revision: session.revision };
      }
      if (message.type === "probe") return check(session);
      if (message.type === "diagnose") {
        const before = check(session);
        if (before.revision !== message.revision) throw new Error(changedReason);
        // Diagnostics are allowed on held screens. They never enter the
        // preparation or text-reading paths, even when the screen is ready.
        const rows = diagnose(session, before.screen);
        if (check(session).revision !== before.revision) throw new Error(changedReason);
        session.reportObserved = true;
        return { rows, revision: before.revision };
      }
      if (role !== "scene") throw new Error("본문 검사는 대화 문서에서만 가능합니다.");
      const ensureCurrent = () => {
        const state = check(session);
        if (state.screen.state !== "ready") throw new Error(state.screen.reason || changedReason);
        if (state.revision !== message.revision) throw new Error(changedReason);
        return state;
      };
      if (message.type === "prepare") {
        discardSample(session);
        await prepareSample(session, ensureCurrent);
        ensureCurrent();
        return { prepared: true };
      }
      if (message.type === "sample" && session.prepared) {
        const result = readSample(session, ensureCurrent);
        ensureCurrent();
        return result;
      }
      throw new Error(changedReason);
    })().then(data => reply({ data }), error => {
      discardSample(session);
      reply({ reason: error.message, held: !session.invalid, screen: error.screen });
    });
    return true;
  });
}
