(() => {
  if (window !== window.top || location.origin !== "https://zeta-ai.io") return;

  const currentRoom = () => /^\/ko\/rooms\/([^/]+)\/?$/.exec(location.pathname)?.[1];
  let room = currentRoom();
  let enteredAt = null;
  const previousRoomBySource = new Map();
  function remember(rawUrl) {
    if (!rawUrl || !URL.canParse(rawUrl, document.baseURI)) return;
    const url = new URL(rawUrl, document.baseURI);
    if (url.origin !== "https://frame.pingpong.ai") return;
    // null includes sources seen without a room or under multiple rooms.
    const owner = room ?? null;
    if (!previousRoomBySource.has(url.href)) previousRoomBySource.set(url.href, owner);
    else if (previousRoomBySource.get(url.href) !== owner) previousRoomBySource.set(url.href, null);
  }
  // Account for an iframe removed or changed immediately before pushState,
  // even when the popup was closed. Only iframe source provenance stays in
  // this isolated document's memory.
  function retiredSources(records) {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof HTMLIFrameElement) remember(record.oldValue);
      for (const node of record.removedNodes) {
        if (node instanceof HTMLIFrameElement) remember(node.src);
        else if (node instanceof Element) for (const frame of node.querySelectorAll("iframe[src]")) remember(frame.src);
      }
    }
  }
  const changes = new MutationObserver(retiredSources);
  changes.observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ["src"], attributeOldValue: true});
  navigation.addEventListener("currententrychange", () => {
    const next = currentRoom();
    if (next === room) return;
    retiredSources(changes.takeRecords());
    for (const frame of document.querySelectorAll("iframe[src]")) remember(frame.src);
    room = next;
    enteredAt = performance.timeOrigin + performance.now();
  });

  function findSceneFrame() {
    // Match each live direct child's WindowProxy to its owner in this document.
    const owners = new Map(Array.from(document.querySelectorAll("iframe"), frame => [frame.contentWindow, frame]));
    let candidate;
    for (let slot = 0; slot < window.length; slot++) {
      const child = window.frames[slot];
      const frame = owners.get(child);
      if (!frame) throw new Error("직속 프레임의 소유 요소를 확인할 수 없어 연결을 보류합니다.");
      const url = frame.src;
      if (!URL.canParse(url) || new URL(url).origin !== "https://frame.pingpong.ai") continue;
      if (candidate) throw new Error("대화 출처의 직속 프레임 후보가 여러 개입니다.");
      candidate = { frame, child, url, slot };
    }
    if (!candidate) throw new Error("대화 출처의 직속 프레임 후보가 없습니다.");
    return candidate;
  }

  function inspectMain(session) {
    if (!room || currentRoom() !== room) throw new Error("제타 대화방 주소에서 실행해 주세요.");
    let candidate;
    try {
      candidate = findSceneFrame();
    } catch (error) {
      error.screen = inspectHostScreen(null);
      throw error;
    }
    const { frame, child, url, slot } = candidate;
    if (previousRoomBySource.has(url) && previousRoomBySource.get(url) !== room) {
      throw new Error("이전 방에서 관측한 대화 프레임 주소가 남아 있습니다. 새 프레임이 열린 뒤 다시 연결하거나 대화방을 새로고침해 주세요.");
    }
    const r = frame.getBoundingClientRect();
    if (!frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
        !r.width || !r.height || r.right <= 0 || r.bottom <= 0 ||
        r.left >= innerWidth || r.top >= innerHeight) {
      const error = new Error("대화 프레임이 화면에 표시되어야 합니다.");
      error.screen = inspectHostScreen(frame);
      throw error;
    }
    const previous = session.candidate;
    if (previous && (previous.frame !== frame || previous.child !== child ||
        previous.url !== url || previous.slot !== slot)) {
      throw new Error("대화 프레임의 위치 또는 문서 연결이 바뀌었습니다.");
    }
    session.candidate = candidate;
    return { href: location.href, room, enteredAt, frameUrl: url, frameSlot: slot,
      hasSceneName: frame.name.startsWith("zeta-scene-"), screen: inspectHostScreen(frame) };
  }
  function diagnoseMain(session, currentScreen, {linked = true} = {}) {
    const rows = [];
    let frame = linked ? session.candidate?.frame : null;
    if (!linked) {
      try {
        frame = findSceneFrame().frame;
        screenEvidence(rows, "A", "iframe", "메인 문서의 직속 후보", "pass",
          "설정 출처가 일치하는 유일한 직속 후보를 찾았습니다. 실제 하위 문서와의 연결은 미확인입니다.");
      } catch {
        screenEvidence(rows, "A", "iframe", "메인 문서의 직속 후보", "fail",
          "소유 요소와 설정 출처가 확인되는 유일한 직속 후보를 결정할 수 없습니다.");
      }
    }
    const screen = inspectHostScreen(frame, rows);
    return linked ? rows : {rows, state: screen.state};
  }
  installDiagnosticEndpoint("main", inspectMain, null, null, diagnoseMain);
})();
