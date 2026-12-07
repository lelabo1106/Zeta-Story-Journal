// Installed by the runner into its temporary panel document before product scripts load.
// Neither this hook, the fixture authority nor fault injection ships in the extension.
export function instrument() {
  const harness = window.fixture = {calls:{collect:0, applyEvent:0, save:0}, settledEvents:0, fault:null};
  const trusted = new WeakSet();
  const connect = chrome.runtime.connect.bind(chrome.runtime);
  chrome.runtime.connect = (...args) => {
    const port = connect(...args);
    if (port.name === "journal-panel") {
      port.onMessage.addListener(m => {
        if (m.type === "locked") harness.context = null;
        if (m.type === "context") harness.context = m;
      });
      port.onDisconnect.addListener(()=>{ harness.context = null; });
    }
    return port;
  };
  function hook(api, name, wrap) {
    let installed;
    Object.defineProperty(api,name,{configurable:true,get:()=>installed,set:fn=>{installed=wrap(fn);}});
  }
  let api;
  Object.defineProperty(window,"ZetaJournal",{configurable:true,get:()=>api,set(value) {
    api = value;
    const originalSession = api.createRoomSession;
    api.createRoomSession = (...args) => {
      const session = originalSession(...args);
      harness.session = session;
      for (const name of ["collect","applyEvent"]) {
        const call = session[name];
        session[name] = data => {
          harness.calls[name]++;
          const result = call(data);
          return name === "applyEvent" ? result.finally(() => { harness.settledEvents++; }) : result;
        };
      }
      return session;
    };
    hook(api,"createRoomStorage", create => () => {
      const storage = create();
      return {
        async loadRoom(id) {
          const fault = harness.fault;
          if (fault?.op === "read") {
            harness.fault = null;
            if (fault.fail) throw Error("synthetic read failure");
            const snapshot = await storage.loadRoom(id);
            await new Promise(resolve=>{harness.release = resolve;});
            return snapshot;
          }
          return storage.loadRoom(id);
        },
        async saveRoom(...args) {
          harness.calls.save++;
          const fault = harness.fault;
          if (fault?.op === "lostReply") {
            harness.fault = null;
            const saved = await storage.saveRoom(...args);
            await fault.afterCommit?.(storage, saved);
            throw Error("synthetic lost reply after commit");
          }
          if (fault?.op === "write") {
            harness.fault = null;
            if (fault.fail) {
              const original = IDBObjectStore.prototype.put;
              IDBObjectStore.prototype.put = function(...items) {
                IDBObjectStore.prototype.put = original;
                const request = original.apply(this,items);
                request.addEventListener("success",()=>this.transaction.abort());
                return request;
              };
            } else await new Promise(resolve=>{harness.release=resolve;});
          }
          return storage.saveRoom(...args);
        }
      };
    });
    hook(api,"mountPanel", mount => args => {
      const handlers = mount(args);
      harness.handlers = handlers;
      return handlers;
    });
  }});
  harness.dispatch = (input, fields = {}) => {
    const {session, generation} = harness.context;
    const envelope = {contract:"timeline", session, generation, fullText:true, completeObservation:true, input,...fields};
    trusted.add(envelope);
    const route = JournalInput.createAdapter(()=>harness.context, x=>trusted.has(x));
    const engine = {applyEvent:e=>new Promise(resolve=>harness.handlers.applyEvent(e,resolve)),
      collect:e=>harness.legacy.collect(e)};
    return route(envelope,engine);
  };
  harness.read = id => ZetaJournal.createRoomStorage().loadRoom(id);
  harness.failSecondStatement = () => {
    const original = ZetaJournal.readTimelineStatements;
    let reads = 0;
    ZetaJournal.readTimelineStatements = text => {
      if (++reads === 2) {
        ZetaJournal.readTimelineStatements = original;
        throw Error("synthetic error on second utterance");
      }
      return original(text);
    };
  };
  harness.pauseAfterAnalysis = () => {
    const original = ZetaJournal.analyzeEvent;
    ZetaJournal.analyzeEvent = async (...args) => {
      ZetaJournal.analyzeEvent = original;
      const answer = await original(...args);
      await new Promise(resolve => { harness.release = resolve; });
      return answer;
    };
  };
  harness.click = label => {
    const btn = [...document.querySelectorAll("#journal-panel button")].find(b=>b.textContent===label && !b.disabled);
    if (!btn) throw Error("버튼 없음 · "+label);
    btn.click();
  };
}
