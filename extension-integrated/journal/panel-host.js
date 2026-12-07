(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const tabId = Number(params.get("tab")), windowId = Number(params.get("win"));
  const journal = window.ZetaJournal;
  const storage = journal.createRoomStorage();
  const approvals = new Map(), drafts = new Map(), settling = new Map();
  let port, session, generation, context, mounted, view = 0, reconnectTimer;
  let closed = false;

  function status(message, retry = false) {
    $("room-state").hidden = false;
    $("message").textContent = message;
    $("retry").hidden = !retry;
  }
  function detach() {
    ++view;
    const room = context?.roomId;
    if (mounted && room) {
      const draft = mounted.captureDraft();
      if (draft) drafts.set(room, draft);
      if (mounted.isSaving()) {
        const pending = mounted.whenSaveSettles().then(ok => {
          if (settling.get(room) === pending) {
            settling.delete(room);
            if (ok && draft) drafts.delete(room);
          }
        });
        settling.set(room, pending);
      }
      mounted();
    }
    mounted = null;
    context = null;
    $("journal-panel").hidden = true;
    $("age-choices").replaceChildren();
    $("age-choices").hidden = true;
    $("recovery").hidden = true;
    $("recovery").querySelector("pre").textContent = "";
    $("feedback").textContent = "";
    $("room-name").hidden = true;
    for (const finish of approvals.values()) finish(false);
    approvals.clear();
  }
  function authorized(active) {
    if (!port || context !== active) return Promise.resolve(false);
    const request = crypto.randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(false), 3500);
      function finish(ok) {
        clearTimeout(timer);
        approvals.delete(request);
        resolve(ok && context === active);
      }
      approvals.set(request, finish);
      try { port.postMessage({type:"authorize", request, session, generation, roomId:active.roomId}); }
      catch { finish(false); }
    });
  }
  function closePanel() {
    if (mounted?.isSaving()) {
      const current = mounted;
      const message = "저장이 끝난 뒤 닫아 주세요.";
      $("feedback").textContent = message;
      current.whenSaveSettles().then(() => {
        if (mounted === current && $("feedback").textContent === message) $("feedback").textContent = "";
      });
      return;
    }
    if (mounted?.hasUnsavedChanges() && !confirm("저장하지 않은 편집을 버리고 도감을 닫을까요?")) return;
    if (chrome.sidePanel.close) {
      chrome.sidePanel.close({tabId}).catch(() => { $("feedback").textContent = "Chrome 사이드 패널 상단의 닫기 버튼을 사용하세요."; });
    } else window.close();
  }
  async function open(active) {
    detach();
    context = active;
    const token = view;
    const roomId = active.roomId;
    $("room-name").hidden = false;
    status("도감 기록을 불러오고 있습니다.");
    try {
      await settling.get(roomId);
      if (token !== view) return;
      const initial = await storage.loadRoom(roomId);
      if (token !== view) return;
      const scoped = {
        loadRoom: id => storage.loadRoom(id),
        async saveRoom(id, snapshot, expected) {
          if (id !== roomId || !await authorized(active)) {
            throw Object.assign(Error("대화방 연결이 변경되었습니다."), {code:"context"});
          }
          return storage.saveRoom(id, snapshot, expected);
        }
      };
      const store = journal.createRoomSession(scoped, initial, {timeline:true, age:true});
      $("room-state").hidden = true;
      let refreshChoices;
      mounted = journal.mountPanel({panel:$("journal-panel"), toggle:$("toggle"), store,
        onClose:closePanel, onReload:() => open(active), onChange:() => refreshChoices?.()});
      refreshChoices = journal.mountAgeChoices($("age-choices"), roomId, store, mounted.applyAgeDecision,
        rows => { if (view === token) $("feedback").textContent = rows.map(row => row.text).join(" "); });
      const saved = drafts.get(roomId);
      if (saved && saved.revision === initial.revision) {
        mounted.restoreDraft(saved);
        drafts.delete(roomId);
      } else if (saved) {
        $("recovery").hidden = false;
        $("recovery").querySelector("pre").textContent = [saved.draft.name,
          ...saved.draft.details.map(row => row.label + " · " + row.value)].join("\n");
        $("recovery").querySelector("button").onclick = () => {
          drafts.delete(roomId);
          $("recovery").hidden = true;
          $("recovery").querySelector("pre").textContent = "";
        };
      }
    } catch (error) {
      if (token !== view) return;
      status(error.code === "format" ? "이 대화방에 저장된 기록을 읽을 수 없습니다." : "도감 기록을 불러오지 못했습니다. 다시 확인해 주세요.", true);
    }
  }
  function connect() {
    clearTimeout(reconnectTimer);
    if (closed) return;
    detach();
    session = null;
    generation = 0;
    status("대화방을 확인하고 있습니다.");
    const channel = chrome.runtime.connect({name:"journal-panel"});
    port = channel;
    channel.onMessage.addListener(message => {
      if (port !== channel) return;
      if (message.type === "authorized") { approvals.get(message.request)?.(message.allowed === true); return; }
      if (message.type === "locked" && typeof message.session === "string" &&
          (!session || session === message.session) && message.generation > generation) {
        session = message.session;
        generation = message.generation;
        detach();
        status("대화방을 확인하고 있습니다.");
        return;
      }
      if (!session || session !== message.session || generation !== message.generation) return;
      if (message.type === "unavailable") { detach(); status("대화방을 확인할 수 없습니다. 제타 대화방을 열고 다시 확인해 주세요.", true); return; }
      const next = JournalInput.context(message, session, generation, tabId, windowId);
      if (next) void open(next);
    });
    channel.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port !== channel) return;
      port = null;
      const established = Boolean(session);
      detach();
      status("대화방 연결이 끊겼습니다. 다시 확인해 주세요.", true);
      if (established && !closed) reconnectTimer = setTimeout(connect, 150);
    });
  }
  $("retry").addEventListener("click", () => {
    if (port) port.postMessage({type:"refresh"});
    else connect();
  });
  window.addEventListener("pagehide", () => {
    closed = true;
    clearTimeout(reconnectTimer);
    detach();
    port?.disconnect();
  });
  connect();
})();
