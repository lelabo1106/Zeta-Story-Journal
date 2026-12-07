// Top document identity only. This endpoint never inspects the conversation DOM.
(() => {
  if (self !== top || location.origin !== "https://zeta-ai.io") return;
  const documentKey = crypto.randomUUID();
  let revision = 0;
  let observed = false;
  let leaving = false;
  function changed() {
    revision++;
    if (observed) chrome.runtime.sendMessage({type: "journal-navigation"}).catch(() => {});
  }
  navigation.addEventListener("currententrychange", changed);
  window.addEventListener("pagehide", () => { leaving = true; changed(); });
  window.addEventListener("pageshow", () => { if (leaving) { leaving = false; changed(); } });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || leaving || message.href !== location.href) return;
    if (message.type === "journal-confirm") {
      reply({confirmed: message.documentKey === documentKey && message.revision === revision});
    } else if (message.type === "journal-probe") {
      observed = true;
      chrome.runtime.sendMessage({type: "journal-proof", key: message.key, href: location.href,
        documentKey, revision}).then(reply, () => reply(false));
      return true;
    }
  });
})();
