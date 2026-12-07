// A panel has its own port and document lease, independent of popup diagnostics.
const journalPanels = new Set();
const journalProofs = new Map();
const journalOrigin = "https://zeta-ai.io";
function journalRoom(href) {
  if (!href || !URL.canParse(href)) return null;
  const url = new URL(href);
  return url.origin === journalOrigin && /^\/ko\/rooms\/([^/]+)\/?$/.exec(url.pathname)?.[1] || null;
}
function panelLocation(sender) {
  if (sender?.id !== chrome.runtime.id || sender.tab || sender.origin !== new URL(chrome.runtime.getURL("/")).origin) return null;
  const url = new URL(sender.url);
  const tabId = Number(url.searchParams.get("tab")), windowId = Number(url.searchParams.get("win"));
  const path = "journal/panel.html?tab=" + tabId + "&win=" + windowId;
  if (url.href !== chrome.runtime.getURL(path) || !Number.isSafeInteger(tabId) || tabId < 0 ||
      !Number.isSafeInteger(windowId) || windowId < 0) return null;
  return {tabId, windowId, path};
}
async function activePanelTab(panel) {
  const tab = await chrome.tabs.get(panel.tabId);
  if (!tab.active || tab.windowId !== panel.windowId || tab.pendingUrl || tab.status !== "complete" || !journalRoom(tab.url)) {
    throw Error("현재 탭에서 확인된 제타 대화방이 없습니다.");
  }
  return tab;
}
async function confirmOccupant(panel, proof) {
  const tab = await activePanelTab(panel);
  if (tab.url !== proof.href) return false;
  // Address frame zero again so replacing the document at the same URL invalidates the lease.
  const response = await chrome.tabs.sendMessage(tab.id, {type:"journal-confirm", href:proof.href,
    documentKey:proof.documentKey, revision:proof.revision}, {frameId:0});
  return response?.confirmed === true && (await activePanelTab(panel)).url === proof.href;
}
async function bindRoom(panel) {
  const generation = ++panel.generation;
  const session = panel.session;
  panel.context = null;
  panel.port.postMessage({type:"locked", session, generation});
  const key = crypto.randomUUID();
  const current = () => journalPanels.has(panel) && panel.generation === generation;
  try {
    const tab = await activePanelTab(panel);
    if (!current()) return;
    const pending = {panel, href:tab.url, generation};
    journalProofs.set(key, pending);
    const ack = await chrome.tabs.sendMessage(tab.id, {type:"journal-probe", key, href:tab.url}, {frameId:0});
    if (!current()) return;
    if (ack !== true || !pending.proof || !await confirmOccupant(panel, pending.proof)) throw Error();
    if (!current()) return;
    panel.context = pending.proof;
    panel.port.postMessage({type:"context", session, generation, tabId:tab.id, windowId:tab.windowId,
      documentId:pending.proof.documentId, roomId:journalRoom(tab.url)});
  } catch {
    if (current()) panel.port.postMessage({type:"unavailable", session, generation});
  } finally { journalProofs.delete(key); }
}
function acceptJournalPanel(port) {
  if (port.name !== "journal-panel") return false;
  const location = panelLocation(port.sender);
  if (!location) { port.disconnect(); return true; }
  const panel = {...location, port, session:crypto.randomUUID(), generation:0, context:null};
  let closed = false;
  port.onDisconnect.addListener(() => { closed = true; journalPanels.delete(panel); });
  // Reject a regular extension tab displaying the same URL.
  // Chrome can omit documentId on a native side-panel port. Require the exact
  // URL to have a single extension context, including among ordinary tabs.
  Promise.all([chrome.runtime.getContexts({documentUrls:[port.sender.url]}),
    chrome.sidePanel.getOptions({tabId:panel.tabId})]).then(([contexts, options]) => {
    if (closed) return;
    const ctx = contexts[0];
    if (contexts.length !== 1 || ctx.contextType !== "SIDE_PANEL" || !ctx.documentId ||
        (port.sender.documentId && port.sender.documentId !== ctx.documentId) ||
        (ctx.windowId >= 0 && ctx.windowId !== panel.windowId) ||
        (ctx.tabId >= 0 && ctx.tabId !== panel.tabId) || !options.enabled || options.path !== panel.path) {
      port.disconnect(); return;
    }
    journalPanels.add(panel);
    port.onMessage.addListener(async msg => {
      if (msg.type === "refresh") { void bindRoom(panel); return; }
      if (msg.type !== "authorize") return;
      const proof = panel.context;
      let allowed = false;
      if (proof && msg.session === panel.session && msg.generation === panel.generation &&
          msg.roomId === journalRoom(proof.href)) {
        try { allowed = await confirmOccupant(panel, proof); } catch { /* Navigation may retire the frame. */ }
      }
      if (closed) return;
      allowed = allowed && panel.context === proof && msg.generation === panel.generation;
      port.postMessage({type:"authorized", request:msg.request, allowed});
      if (!allowed && panel.context === proof) void bindRoom(panel);
    });
    void bindRoom(panel);
  }).catch(() => { if (!closed) port.disconnect(); });
  return true;
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.documentId ||
      sender.origin !== journalOrigin || !sender.tab) return;
  if (message.type === "journal-proof") {
    const pending = journalProofs.get(message.key);
    if (!pending || pending.proof || !journalPanels.has(pending.panel) || sender.documentLifecycle !== "active" ||
        sender.tab.id !== pending.panel.tabId || sender.tab.windowId !== pending.panel.windowId ||
        pending.panel.generation !== pending.generation || pending.href !== message.href ||
        typeof message.documentKey !== "string" || !Number.isSafeInteger(message.revision)) { reply(false); return; }
    pending.proof = {href:message.href, documentId:sender.documentId, documentKey:message.documentKey, revision:message.revision};
    reply(true);
  } else if (message.type === "journal-navigation") {
    for (const panel of journalPanels) {
      if (panel.tabId === sender.tab.id && (!panel.context || panel.context.documentId === sender.documentId)) void bindRoom(panel);
    }
  }
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (!change.url && !change.status) return;
  for (const panel of journalPanels) if (panel.tabId === id) void bindRoom(panel);
});
chrome.tabs.onActivated.addListener(({windowId}) => {
  for (const panel of journalPanels) if (panel.windowId === windowId) void bindRoom(panel);
});
chrome.tabs.onRemoved.addListener(id => {
  for (const panel of journalPanels) if (panel.tabId === id) panel.port.disconnect();
});
