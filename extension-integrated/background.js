importScripts("integration/panel-connection.js");
const mainOrigin = "https://zeta-ai.io";
const sceneOrigin = "https://frame.pingpong.ai";
const links = new Map();
const clients = new Set();
const lost = "문서 연결이 끊겼습니다. 연결을 다시 확인해 주세요.";
const reload = "문서에 연결할 수 없습니다. 대화방을 새로고침한 뒤 연결을 확인해 주세요.";
const oldScene = "대화 프레임 문서가 현재 방으로 이동한 뒤 새로 열렸는지 확인할 수 없습니다. 대화방을 새로고침해 주세요.";

function originOf(url) {
  try { return new URL(url).origin; } catch { return null; }
}
function limited(promise) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("응답 시간이 초과되었습니다. 연결을 다시 확인해 주세요.")), 3500);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
function release(client) {
  const link = client.link;
  if (!link) return;
  client.link = null;
  links.delete(link.key);
  for (const peer of Object.values(link.peers)) {
    peer.reject?.(new Error(lost));
    peer.port?.disconnect();
  }
}
// Only these fixed frame relationship failures allow a fresh host-only observation.
// Navigation, focus/lifecycle loss and stale requests always discard both sides.
const frameFailures = new Set([
  oldScene, "이전 방에서 관측한 대화 프레임 주소가 남아 있습니다. 새 프레임이 열린 뒤 다시 연결하거나 대화방을 새로고침해 주세요.",
  "직속 프레임의 소유 요소를 확인할 수 없어 연결을 보류합니다.",
  "대화 출처의 직속 프레임 후보가 여러 개입니다.", "대화 출처의 직속 프레임 후보가 없습니다.",
  "대화 프레임이 화면에 표시되어야 합니다.",
  "프레임 후보가 중복되거나 현재 문서의 출처와 주소가 일치하지 않습니다.",
  "대화 프레임 후보의 위치에서 해당 문서의 응답을 확인할 수 없습니다.",
  "선택한 프레임과 응답한 문서의 위치 또는 주소가 일치하지 않습니다.",
  "대화 프레임의 이름 접두어가 실제 문서와 일치하지 않습니다.",
  "대화 문서가 메인 문서의 직속 프레임인지 확인할 수 없습니다."
]);
function invalidate(client, reason, screen) {
  const link = client.link;
  if (!link) return;
  const { href, tabId, diagnosing, stage } = link;
  const hostId = link.peers.main?.documentId;
  release(client);
  if (diagnosing && !link.bound && !link.reportOnly && hostId && frameFailures.has(reason)) {
    void diagnoseUnpairedHost(link, hostId, reason);
    return;
  }
  const report = diagnosing ? unavailableReport(stage, reason) : null;
  client.popup.postMessage({ type: "invalid", reason, screen, href, tabId,
    report });
}
function current(link) {
  if (link.client.link !== link) throw new Error(lost);
}
async function checkTab(link) {
  const tab = await chrome.tabs.get(link.tabId).catch(() => null);
  current(link);
  if (!tab?.active || tab.windowId !== link.windowId || tab.pendingUrl || tab.status !== "complete" ||
      tab.url !== link.href || originOf(tab.url) !== mainOrigin) {
    throw new Error("활성 탭의 대화방 주소와 로딩 상태를 다시 확인해 주세요.");
  }
}

function receivePeer(port, link, role) {
  const peer = link?.peers[role];
  const s = port.sender;
  const main = role === "main";
  if (!peer || peer.port || s?.id !== chrome.runtime.id || !s.documentId ||
      (link.expectedHostId && s.documentId !== link.expectedHostId) ||
      s.tab?.id !== link.tabId || s.tab?.windowId !== link.windowId ||
      s.documentLifecycle !== "active" || !Number.isInteger(s.frameId) ||
      (main ? s.frameId !== 0 : s.frameId <= 0) ||
      s.origin !== (main ? mainOrigin : sceneOrigin) || s.origin !== originOf(s.url) ||
      (!main && s.url !== peer.expectedUrl)) {
    port.disconnect();
    if (peer) {
      const reason = main && s?.url !== peer.expectedUrl
        ? "대화방과 메인 문서의 주소가 다릅니다. 대화방을 새로고침해 주세요."
        : "프레임 후보가 중복되거나 현재 문서의 출처와 주소가 일치하지 않습니다.";
      invalidate(link.client, reason);
    }
    return;
  }
  peer.port = port;
  peer.documentId = s.documentId;
  peer.frameId = s.frameId;
  peer.senderUrl = s.url;
  const onLost = (reason, screen) => {
    if (link.client.link === link) invalidate(link.client, reason, screen);
  };
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; onLost(lost); });
  port.onMessage.addListener(message => {
    if (link.client.link !== link) return;
    if (message.type === "invalid") onLost(message.reason, message.screen);
    if (link.reportOnly && message.type === "hostChanged" && Number.isSafeInteger(message.revision)) {
      peer.revision = Math.max(peer.revision ?? 0, message.revision);
    }
    if (message.type === "change") rememberScreen(link, peer, message);
  });
  peer.resolve();
}

async function openPeer(link, role, expectedUrl, frameSlot = null) {
  current(link);
  const peer = { expectedUrl, frameSlot };
  link.peers[role] = peer;
  const connected = new Promise((resolve, reject) => Object.assign(peer, { resolve, reject }));
  // A DOM slot is not a Chrome frameId. Discover the scene, then bind its authenticated port.
  const options = role === "main" ? { frameId: 0 } : {};
  const unavailable = role === "main" ? reload : "대화 프레임 후보의 위치에서 해당 문서의 응답을 확인할 수 없습니다.";
  const delivery = chrome.tabs.sendMessage(link.tabId, { type: "open", key: link.key, role, frameSlot,
    expectedUrl: role === "main" ? expectedUrl : undefined, reportOnly: link.reportOnly === true }, options)
    .then(ack => { if (!ack?.opened) throw new Error(unavailable); return ack; })
    .catch(() => { throw new Error(unavailable); });
  const [, ack] = await limited(Promise.all([connected, delivery]));
  current(link);
  // Chrome can retain the committed sender URL on pushState. The isolated
  // top script confirms the requested live URL and its document_start URL.
  if (role === "main" && peer.senderUrl !== expectedUrl && peer.senderUrl !== ack.originalUrl) {
    throw new Error("대화방과 메인 문서의 주소가 다릅니다. 대화방을 새로고침해 주세요.");
  }
}
async function callPeer(link, role, type) {
  current(link);
  const peer = link.peers[role];
  // Probe the current occupant of the frame. Address the text request directly
  // to the authenticated document between two rounds of frame and URL checks.
  const target = type === "probe" || type === "confirmHost" ? { frameId: peer.frameId } : { documentId: peer.documentId };
  const answer = await limited(chrome.tabs.sendMessage(link.tabId,
    { type, role, key: link.key, revision: peer.revision }, target)
    .catch(() => { throw new Error(lost); }));
  current(link);
  if (!answer?.data) {
    if (answer?.held && type !== "probe") throw new InspectionHeld(answer.reason);
    const error = new Error(answer?.reason || lost);
    error.screen = answer?.screen;
    throw error;
  }
  return answer.data;
}
function validateMain(link, main) {
  if (!Number.isInteger(main.frameSlot) || main.frameSlot < 0 ||
      main.href !== link.href || originOf(main.frameUrl) !== sceneOrigin ||
      main.room !== /^\/ko\/rooms\/([^/]+)\/?$/.exec(new URL(link.href).pathname)?.[1]) {
    throw new Error("메인 문서의 대화방 주소를 확인할 수 없습니다.");
  }
}
async function verify(link) {
  await checkTab(link);
  const [main, scene] = await Promise.all([
    callPeer(link, "main", "probe"), callPeer(link, "scene", "probe")
  ]);
  validateMain(link, main);
  const peer = link.peers.scene;
  if (main.frameSlot !== peer.frameSlot || scene.frameSlot !== peer.frameSlot ||
      main.frameUrl !== scene.href || scene.href !== peer.expectedUrl ||
      link.peers.main.documentId === peer.documentId) {
    throw new Error("선택한 프레임과 응답한 문서의 위치 또는 주소가 일치하지 않습니다.");
  }
  if (main.hasSceneName && !scene.hasSceneName) {
    throw new Error("대화 프레임의 이름 접두어가 실제 문서와 일치하지 않습니다.");
  }
  if (main.enteredAt !== null && !(Number.isFinite(main.enteredAt) &&
      Number.isFinite(scene.documentStartedAt) && scene.documentStartedAt > main.enteredAt)) {
    throw new Error(oldScene);
  }
  await checkTab(link);
  link.room = main.room;
  link.reboundRoom = main.enteredAt !== null;
  rememberScreen(link, link.peers.main, main);
  rememberScreen(link, peer, scene);
}

class InspectionHeld extends Error {}

const blockingModes = new Set(["saved_list", "saved_preview", "editing", "deleting", "profile_selection"]);
const conflictingScreens = "메인 화면과 대화 문서의 상태가 충돌해 검사를 보류합니다.";
function currentScreen(link) {
  const host = link.peers.main.screen;
  const scene = link.peers.scene.screen;
  if (host.state === "ready") return scene;
  if (host.state === "unknown" && scene.state === "unknown" && host.reason !== scene.reason) {
    return { state: "unknown", reason: host.reason + " / " + scene.reason };
  }
  if (scene.state === "ready" || host.state === scene.state) return host;
  if (host.state === "saved_list" && scene.state === "saved_preview") return scene;
  if (scene.state === "saved_list" && host.state === "saved_preview") return host;
  if (blockingModes.has(host.state) && !blockingModes.has(scene.state)) return host;
  if (blockingModes.has(scene.state) && !blockingModes.has(host.state)) return scene;
  return { state: "unknown", reason: conflictingScreens };
}
function publish(link, type = "screen", fields = {}) {
  if (!link.bound) return;
  link.client.popup.postMessage({ type, key: link.key, room: link.room, generation: link.generation,
    screen: currentScreen(link), busy: link.busy, ...fields });
}
function rememberScreen(link, peer, data) {
  if (!data.screen || !Number.isSafeInteger(data.revision) || data.revision < 0) {
    invalidate(link.client, "화면 상태 응답을 확인할 수 없습니다.");
    return;
  }
  if (peer.revision !== undefined && data.revision <= peer.revision) return;
  peer.screen = data.screen;
  peer.revision = data.revision;
  link.generation++;
  publish(link);
}

function unevaluated(name) {
  return { name, state: "unknown", rows: [{ category: "A", target: name, condition: "현재 문서의 화면·수집 대상",
    status: "unevaluated", blocking: false, evidence: "같은 연결에서 유효한 진단 결과를 확인할 수 없습니다." }] };
}
function unavailableReport(stage, reason) {
  return { state: "unknown", blocked: true, documents: [
    { name: "연결 확인", state: "unknown", rows: [{ category: "A", target: "활성 대화방", condition: stage,
      status: "fail", blocking: true, evidence: frameFailures.has(reason) ? reason :
        "이 시점의 탭·문서 조합을 확인할 수 없어 본문 검사를 보류합니다." }] },
    unevaluated("메인 페이지"), unevaluated("대화 프레임")
  ] };
}
function diagnosticDocument(name, peer, result) {
  if (result.status !== "fulfilled" || result.value.revision !== peer.revision ||
      !Array.isArray(result.value.rows) || !result.value.rows.length) return unevaluated(name);
  // Only the report schema crosses into the UI. No session, sender, URL,
  // room, DOM node, or sampled text is part of this payload.
  const rows = result.value.rows.map(({category, target, condition, status, blocking, evidence}) =>
    ({category, target, condition, status, blocking, evidence}));
  if (!rows.every(r => ["A", "B", "C"].includes(r.category) && ["pass", "fail", "unevaluated"].includes(r.status) &&
      typeof r.blocking === "boolean" && [r.target, r.condition, r.evidence].every(x => typeof x === "string"))) {
    return unevaluated(name);
  }
  return { name, state: peer.screen.state, rows };
}
async function diagnoseUnpairedHost(previous, documentId, reason) {
  const {client, href, tabId, windowId, stage} = previous;
  const link = {client, href, tabId, windowId, stage, key: crypto.randomUUID(), peers: {},
    diagnosing: true, reportOnly: true, expectedHostId: documentId};
  client.link = link;
  links.set(link.key, link);
  try {
    await checkTab(link);
    await openPeer(link, "main", href);
    const observed = await callPeer(link, "main", "hostReport");     // pinned Chrome document
    const confirmed = await callPeer(link, "main", "confirmHost");   // current occupant of frame 0
    await checkTab(link);
    const report = unavailableReport(stage, reason);
    if (Number.isSafeInteger(confirmed.revision) && confirmed.revision >= (link.peers.main.revision ?? 0) &&
        observed.revision === confirmed.revision &&
        observed.state === confirmed.state &&
        (["ready", "unknown", "generating", "transitioning"].includes(confirmed.state) || blockingModes.has(confirmed.state)) &&
        JSON.stringify(observed.rows) === JSON.stringify(confirmed.rows)) {
      report.documents[1] = diagnosticDocument("메인 페이지", {revision: confirmed.revision, screen: {state: confirmed.state}},
        {status: "fulfilled", value: confirmed});
    }
    release(client);
    client.popup.postMessage({type: "invalid", reason, href, tabId, report});
  } catch (error) {
    if (client.link === link) invalidate(client, error.message);
  }
}
async function diagnose(link) {
  if (link.busy) {
    // A popup request may cross a busy-state notification in transit.
    const report = unavailableReport("동시에 진행 중인 검사");
    report.documents[0].rows[0].evidence = "기존 검사가 끝나기 전에는 별도 화면 진단을 시작할 수 없습니다.";
    link.client.popup.postMessage({ type: "diagnostic", key: link.key, generation: link.generation, report });
    return;
  }
  link.busy = true;
  link.diagnosing = true;
  link.stage = "진단 전후 탭·프레임·문서 재검증";
  publish(link);
  await verify(link);
  const generation = link.generation;
  const [main, scene] = await Promise.allSettled([callPeer(link, "main", "diagnose"), callPeer(link, "scene", "diagnose")]);
  await verify(link);
  const screen = currentScreen(link);
  const stable = generation === link.generation;
  const conflict = screen.reason === conflictingScreens;
  const documents = [{name: "연결 확인", state: screen.state, rows: [
    { category: "A", target: "탭·방·메인 문서·대화 프레임", condition: "현재 연결의 신원과 대응 관계", status: "pass",
      blocking: false, evidence: link.reboundRoom
        ? "두 문서의 신원과 직속 관계, 방 이동 이후에 열린 대화 문서와 프레임 주소를 확인했습니다."
        : "두 문서의 출처·주소, 직속 프레임 위치와 Chrome 발신 문서를 진단 전후에 대조했습니다." },
    { category: "A", target: "두 문서의 진단 시점", condition: "화면 변경 번호의 일치", status: stable ? "pass" : "fail",
      blocking: false, evidence: stable ? "진단 전후에 두 문서의 변경 번호가 유지됐습니다." : "진단 중 화면이 바뀌어 두 문서의 관측을 폐기했습니다. 현재 화면에서 다시 진단할 수 있습니다." },
    { category: "B", target: "메인·대화 문서", condition: "두 문서의 화면 상태 대조",
      status: conflict ? "fail" : screen.state === "unknown" ? "unevaluated" : "pass", blocking: conflict,
      evidence: conflict ? conflictingScreens : screen.state === "unknown" ? "한 문서 이상에서 확정할 수 없는 조건이 있습니다." : "두 문서의 화면 상태를 함께 평가했습니다." },
    { category: "A", target: "수동 본문 검사", condition: "사용자 검사 요청과 읽기 전후 재검증", status: "unevaluated",
      blocking: false, evidence: "원문 없는 화면 진단입니다. 본문 검사 요청 시 배치 안정성과 최종 문서 상태를 다시 확인합니다." }
  ]}];
  documents.push(stable ? diagnosticDocument("메인 페이지", link.peers.main, main) : unevaluated("메인 페이지"),
    stable ? diagnosticDocument("대화 프레임", link.peers.scene, scene) : unevaluated("대화 프레임"));
  link.busy = false;
  link.diagnosing = false;
  publish(link);
  link.client.popup.postMessage({ type: "diagnostic", key: link.key, generation: link.generation,
    report: { state: screen.state, blocked: screen.state !== "ready", documents } });
}

async function sample(link, generation) {
  function ensureReady() {
    current(link);
    const screen = currentScreen(link);
    if (screen.state !== "ready") throw new InspectionHeld(screen.reason || "현재 화면에서는 검사를 보류합니다.");
    if (generation !== link.generation) throw new InspectionHeld("검사 중 화면이 바뀌었습니다. 다시 검사해 주세요.");
  }
  if (link.busy) return;
  link.busy = true;
  try {
    ensureReady();
    await verify(link);
    ensureReady();
    await callPeer(link, "scene", "prepare");  // Geometry only, no speaker or body text.
    await verify(link);                       // A host overlay may have opened during preparation.
    ensureReady();
    const result = await callPeer(link, "scene", "sample");
    await verify(link);
    ensureReady();
    link.busy = false;
    publish(link, "result", { result });
  } catch (error) {
    current(link);
    if (!(error instanceof InspectionHeld)) throw error;
    // Keep this request exclusive through its final recheck.
    await verify(link);
    current(link);
    link.busy = false;
    publish(link, "screen", { reason: error.message });
  }
}

async function handle(client, message) {
  let link = client.link;
  try {
    if (message.type === "connect") {
      release(client);
      link = { key: crypto.randomUUID(), client, tabId: message.tabId, windowId: message.windowId,
        href: message.href, peers: {}, bound: false, busy: false, generation: 0,
        diagnosing: message.diagnose === true, stage: "활성 탭·대화방 주소·로딩 상태" };
      client.link = link;
      links.set(link.key, link);
      await checkTab(link);
      link.stage = "메인 문서 연결과 발신자 신원";
      await openPeer(link, "main", link.href);
      link.stage = "직속 대화 프레임 후보와 현재 방의 일치";
      const main = await callPeer(link, "main", "probe");
      validateMain(link, main);
      link.stage = "대화 프레임의 실제 문서와 발신자 신원";
      await openPeer(link, "scene", main.frameUrl, main.frameSlot);
      link.stage = "두 문서의 출처·주소·직속 프레임 위치";
      await verify(link);
      current(link);
      link.bound = true;
      publish(link, "linked");
      if (link.diagnosing) await diagnose(link);
    } else if (message.type === "diagnose" && link?.bound && message.key === link.key) {
      await diagnose(link);
    } else if (message.type === "sample" && link?.bound && message.key === link.key) {
      await sample(link, message.generation);
    } else if (link) {
      invalidate(client, "검사 확인이 만료되었습니다. 연결을 다시 확인해 주세요.");
    }
  } catch (error) {
    if (link && client.link === link) invalidate(client, error.message, error.screen);
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (acceptJournalPanel(port)) return;
  const s = port.sender;
  if (port.name === "popup" && s?.id === chrome.runtime.id &&
      s.url === chrome.runtime.getURL("popup.html")) {
    const client = { popup: port, link: null };
    clients.add(client);
    port.onMessage.addListener(message => { void handle(client, message); });
    port.onDisconnect.addListener(() => { release(client); clients.delete(client); });
    return;
  }
  const [role, key] = port.name.split("/");
  if (role === "main" || role === "scene") receivePeer(port, links.get(key), role);
  else port.disconnect();
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  for (const client of clients) {
    if (client.link?.tabId === tabId && (change.status === "loading" || change.url)) {
      invalidate(client, "대화방 주소 또는 문서가 바뀌었습니다. 현재 대화방에서 연결을 다시 확인해 주세요.");
    }
  }
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  for (const client of clients) {
    if (client.link?.windowId === windowId && client.link.tabId !== tabId) invalidate(client, "활성 탭이 바뀌었습니다.");
  }
});
chrome.tabs.onRemoved.addListener(tabId => {
  for (const client of clients) if (client.link?.tabId === tabId) invalidate(client, lost);
});
