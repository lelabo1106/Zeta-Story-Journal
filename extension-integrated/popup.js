const el = id => document.getElementById(id);
const descriptions = {
  ready: "정상 대화 화면 · 검사 가능 후보",
  generating: "답변 생성 중 또는 전송 불가 · 검사 보류",
  saved_list: "저장된 대화 목록 · 검사 차단",
  saved_preview: "저장된 대화 미리보기 · 검사 차단",
  editing: "답변 수정 중 · 검사 보류",
  deleting: "삭제 대상 선택 중 · 검사 보류",
  profile_selection: "프로필 선택 중 · 검사 차단",
  transitioning: "화면 전환 중 · 검사 보류",
  unknown: "화면 상태 미확인 · 검사 보류"
};
let tab, port, key, generation;
let view = 0;
let pendingDiagnostic;
let journalTab = null;
el("open-journal").addEventListener("click", () => {
  if (journalTab === null) return;
  chrome.sidePanel.open({tabId: journalTab}).then(() => window.close()).catch(() => {
    el("journal-error").textContent = "도감을 열지 못했습니다. 팝업을 다시 열어 주세요.";
  });
});
el("version").textContent = "v" + chrome.runtime.getManifest().version;

function clearDiagnostic() {
  el("diagnostic-report").textContent = "";
  el("diagnostic-report").hidden = true;
  el("diagnostic-status").textContent = "";
}
function cancelDiagnostic() {
  pendingDiagnostic?.(null);
  pendingDiagnostic = null;
  clearDiagnostic();
}
function showDiagnostic(report) {
  const classes = { A: "데이터 안전성", B: "위험 화면", C: "보조 UI" };
  const statuses = { pass: "통과", fail: "실패", unevaluated: "미평가" };
  const lines = [`화면 상태 · ${descriptions[report.state] || descriptions.unknown}`,
    `현재 본문 검사 · ${report.blocked ? "차단" : "가능 후보"}`];
  for (const doc of report.documents) {
    lines.push("", `■ ${doc.name} · ${descriptions[doc.state] || descriptions.unknown}`);
    for (const row of doc.rows) {
      const impact = row.blocking ? "본문 차단" : row.status === "unevaluated" ? "판정 근거 없음" : "차단 근거 아님";
      lines.push(`[${row.category} · ${classes[row.category]}] ${row.target} · ${row.condition} · ${statuses[row.status]} · ${impact}`,
        row.evidence);
    }
  }
  el("diagnostic-report").textContent = lines.join("\n");
  el("diagnostic-report").hidden = false;
  el("diagnostic-status").textContent = "요청 시점의 화면 진단 결과";
  el("diagnose").disabled = false;
  pendingDiagnostic?.(report);
  pendingDiagnostic = null;
}
function clearSample() {
  el("readout").hidden = true;
  for (const id of ["total", "selected", "excluded", "speaker", "body"]) el(id).textContent = "";
  el("sample").disabled = true;
}
function showScreen(state) {
  const known = Object.hasOwn(descriptions, state) ? state : "unknown";
  el("screen").dataset.state = known;
  el("screen").textContent = descriptions[known];
}
function disconnect() {
  key = null;
  generation = -1;
  const old = port;
  port = null;
  old?.disconnect();
}
async function refresh(reason = "", invalid = null) {
  const latest = ++view;
  journalTab = null;
  el("open-journal").disabled = true;
  if (!invalid?.report) cancelDiagnostic();
  else clearDiagnostic();
  disconnect();
  clearSample();
  showScreen("unknown");
  el("panel").hidden = true;
  el("room").textContent = "";
  el("outside").textContent = "현재 탭을 확인하고 있습니다.";
  el("outside").hidden = false;
  let active;
  try { [active] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch { /* Empty state. */ }
  if (latest !== view) return;
  tab = active;
  if (Number.isInteger(active?.id)) {
    const path = "journal/panel.html?tab=" + active.id + "&win=" + active.windowId;
    chrome.sidePanel.setOptions({tabId: active.id, path, enabled: true}).then(() => {
      if (latest !== view) return;
      journalTab = active.id;
      el("open-journal").disabled = false;
    }).catch(() => { if (latest === view) el("journal-error").textContent = "탭별 도감 설정을 확인할 수 없습니다."; });
  }
  const room = /^https:\/\/zeta-ai\.io\/ko\/rooms\/([^/?#]+)\/?(?:[?#].*)?$/.exec(tab?.url || "");
  if (!room) {
    cancelDiagnostic();
    el("outside").textContent = "제타 대화방에서 실행해 주세요.";
    return;
  }
  el("outside").hidden = true;
  el("panel").hidden = false;
  el("room").textContent = room[1];
  el("connect").disabled = false;
  el("diagnose").disabled = false;
  el("frame").textContent = reason ? "연결 보류" : "검사 전";
  if (invalid?.tabId === tab.id && invalid.href === tab.url && invalid.screen?.state !== "ready") {
    showScreen(invalid.screen?.state);
  }
  el("status").textContent = reason || "연결 확인을 눌러 현재 대화방과 화면 상태를 확인하세요.";
  if (invalid?.report) {
    if (invalid.tabId === tab.id && invalid.href === tab.url) showDiagnostic(invalid.report);
    else cancelDiagnostic();
  }
}

function connect(diagnose = false) {
  if (!diagnose) cancelDiagnostic();
  disconnect();
  clearSample();
  showScreen("unknown");
  el("connect").disabled = true;
  el("diagnose").disabled = true;
  el("frame").textContent = "확인 중";
  el("status").textContent = "현재 문서를 확인하고 있습니다.";
  const activePort = chrome.runtime.connect({ name: "popup" });
  port = activePort;
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port === activePort) void refresh("연결이 종료되었습니다. 연결 확인을 다시 눌러 주세요.");
  });
  port.onMessage.addListener(message => {
    if (port !== activePort) return;
    if (message.type === "invalid") { void refresh(message.reason, message); return; }
    if (message.type === "diagnostic") {
      if (pendingDiagnostic && message.key === key && message.generation === generation) showDiagnostic(message.report);
      else cancelDiagnostic();
      return;
    }
    if (!["linked", "screen", "result"].includes(message.type)) return;
    if (message.room !== el("room").textContent || (key && message.key !== key)) {
      void refresh("검사 중 대화방이 변경되었습니다.");
      return;
    }
    if (message.generation < generation) return;
    if (message.generation !== generation && !pendingDiagnostic) clearDiagnostic();
    key = message.key;
    generation = message.generation;
    clearSample();
    showScreen(message.screen.state);
    const ready = message.screen.state === "ready";
    el("connect").disabled = message.busy;
    el("diagnose").disabled = message.busy || Boolean(pendingDiagnostic);
    el("sample").disabled = !ready || message.busy;
    el("frame").textContent = "현재 문서 연결됨";
    el("status").textContent = (!ready && message.screen.reason) || message.reason ||
      (message.busy ? "화면이 바뀌어 검사 결과를 다시 확인하고 있습니다." :
       ready ? "본문 검사를 누르면 현재 선택된 답변을 한 번 읽습니다." : "화면 상태를 확인해 주세요.");
    if (JournalInput.inspect(message).kind === "diagnostic" && ready && !message.busy) {
      const result = message.result;
      for (const id of ["total", "selected", "excluded"]) el(id).textContent = String(result[id]);
      el("speaker").textContent = result.speaker || "화자 미확인";
      el("body").textContent = result.body || "빈 본문";
      el("readout").hidden = false;
      el("status").textContent = "현재 불러온 본문을 한 번 읽었습니다. 샘플은 미확정이며 저장하지 않습니다.";
    }
  });
  port.postMessage({ type: "connect", tabId: tab.id, windowId: tab.windowId, href: tab.url, diagnose });
}
el("connect").addEventListener("click", () => connect());

// The local popup console can request exactly the same sanitized report as the button.
function requestScreenDiagnostic() {
  if (!tab || el("panel").hidden || el("diagnose").disabled || pendingDiagnostic) return Promise.resolve(null);
  clearDiagnostic();
  clearSample();
  el("diagnose").disabled = true;
  el("connect").disabled = true;
  el("diagnostic-status").textContent = "연결과 두 문서의 화면 조건을 확인하고 있습니다.";
  return new Promise(resolve => {
    pendingDiagnostic = resolve;
    if (port && key) port.postMessage({ type: "diagnose", key });
    else connect(true);
  });
}
el("diagnose").addEventListener("click", () => { void requestScreenDiagnostic(); });
el("sample").addEventListener("click", () => {
  if (!port || !key || el("sample").disabled || el("screen").dataset.state !== "ready") return;
  clearDiagnostic();
  clearSample();
  el("connect").disabled = true;
  el("diagnose").disabled = true;
  el("status").textContent = "선택된 본문과 문서 연결을 다시 확인하고 있습니다.";
  port.postMessage({ type: "sample", key, generation });
});
chrome.tabs.onActivated.addListener(() => { void refresh(); });
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === tab?.id && (change.url || change.status === "loading")) void refresh("대화방 또는 문서가 변경되었습니다.");
});
window.addEventListener("pagehide", () => { ++view; disconnect(); clearSample(); cancelDiagnostic(); });
void refresh();
