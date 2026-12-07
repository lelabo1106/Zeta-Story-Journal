(() => {
  if (location.origin !== "https://frame.pingpong.ai" || window === top || parent !== top ||
      location.ancestorOrigins.length !== 1 || location.ancestorOrigins[0] !== "https://zeta-ai.io") return;

  function inspectScene(session) {
    session.liveLayout = null;
    for (let slot = 0; slot < parent.length; slot++) {
      if (parent.frames[slot] !== window) continue;
      const viewport = {};
      let screen = inspectChatScreen(viewport);
      if (screen.state === "ready") {
        const view = inspectMessages(viewport.log, viewport.items);
        screen = view.screen;
        if (view.layout && waitingForStableLayout(session, view.layout)) {
          screen = { state: "transitioning", reason: "선택된 본문이나 배치가 변경되어 다시 확인하고 있습니다." };
        } else {
          session.liveLayout = view.layout;
        }
      }
      if (screen.state !== "ready" && !session.awaitingPaint) session.observedLayout = null;
      return { href: location.href, frameSlot: slot, hasSceneName: window.name.startsWith("zeta-scene-"), screen };
    }
    throw new Error("대화 문서가 메인 문서의 직속 프레임인지 확인할 수 없습니다.");
  }

  function waitingForStableLayout(session, layout) {
    const previous = session.observedLayout;
    session.observedLayout = layout;
    if (previous && !sameMessageLayout(previous, layout) && !session.awaitingPaint) {
      session.awaitingPaint = true;
      // Avoid treating two synchronous probes of a moved selection as settled.
      requestAnimationFrame(() => { session.awaitingPaint = false; });
    }
    return session.awaitingPaint === true;
  }

  function readyLayout(session, ensureCurrent) {
    const { screen } = ensureCurrent();
    if (screen.state !== "ready" || !session.liveLayout) throw new Error(screen.reason || "화면 상태를 확인할 수 없습니다.");
    return session.liveLayout;
  }

  const changed = "본문 배치가 바뀌었습니다. 답변 전환이 끝난 뒤 다시 검사해 주세요.";
  async function prepareSample(session, ensureCurrent) {
    const before = readyLayout(session, ensureCurrent);
    // One geometry comparison per requested inspection. It never establishes generation success.
    await new Promise(resolve => setTimeout(resolve, 220));
    const after = readyLayout(session, ensureCurrent);
    if (!sameMessageLayout(before, after)) throw new Error(changed);
    session.prepared = after;
    session.checkGeometry = () => {
      if (!session.prepared || !session.liveLayout || !sameMessageLayout(session.prepared, session.liveLayout)) throw new Error(changed);
    };
    return { prepared: true };
  }

  function readSample(session, ensureCurrent) {
    const view = readyLayout(session, ensureCurrent);
    if (!session.prepared || !sameMessageLayout(session.prepared, view)) throw new Error(changed);
    const body = readMessageText(view.chosen.at(-1).body, 240);
    if (!body) throw new Error(changed);
    return {
      total: view.rows.length, selected: view.chosen.length, excluded: view.rows.length - view.chosen.length,
      speaker: view.speaker ? readMessageText(view.speaker, 60) || null : null, body
    };
  }
  function diagnoseScene(session, current) {
    const rows = [], viewport = {};
    inspectChatScreen(viewport, rows);
    if (viewport.log) inspectMessages(viewport.log, viewport.items || buildChatItems(viewport.log), rows);
    else screenEvidence(rows, "A", "선택 본문", "항목 소속과 답변 선택", "unevaluated", "현재 대화에 속하는 유일한 활성 log가 필요합니다.");
    if (session.awaitingPaint || current.reason === "선택된 본문이나 배치가 변경되어 다시 확인하고 있습니다.") {
      screenEvidence(rows, "A", "선택 본문", "연속 관측 배치", "fail", "이전 관측 뒤 선택된 본문 또는 그 배치가 변했습니다.");
    }
    return rows;
  }
  installDiagnosticEndpoint("scene", inspectScene, prepareSample, readSample, diagnoseScene);
})();
