import {spawn} from "node:child_process";
import {once} from "node:events";
import {StringDecoder} from "node:string_decoder";
import {setTimeout as delay} from "node:timers/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

export const root = fileURLToPath(new URL("../extension-integrated", import.meta.url));
export const roomUrl = room => "https://zeta-ai.io/ko/rooms/" + room;
const sceneOrigin = "https://frame.pingpong.ai";
const rooms = new Set(["synthetic-a", "synthetic-b"]);
function fixture(raw) {
  const url = new URL(raw);
  const room = url.pathname.split("/").pop();
  if (!rooms.has(room)) return null;
  if ([roomUrl(room), roomUrl(room) + "?view=second"].includes(url.href)) {
    return '<!doctype html><meta charset="utf-8"><style>body{margin:0}nav{padding:8px}iframe{width:100%;height:520px;border:0}</style>' +
      '<nav>로컬 합성 대화 · <a href="/ko/rooms/synthetic-a">A방</a> · <a href="/ko/rooms/synthetic-b">B방</a></nav>' +
      '<iframe name="zeta-scene-test" src="' + sceneOrigin + '/fixture/' + room + '"></iframe>';
  }
  if (url.href !== sceneOrigin + "/fixture/" + room) return null;
  return '<!doctype html><meta charset="utf-8"><div role="log" aria-label="Chat messages"><article><span class="caption1">합성 화자</span><div class="chat">합성 문장 ' + room +
    '</div></article></div><textarea aria-label="내용 입력하기"></textarea><button aria-label="Send" data-testid="chat-send-button">Send</button>';
}
export async function wait(check, label) {
  let last;
  for (let i=0; i<100; i++) {
    try { const value = await check(); if (value) return value; } catch (error) { last = error; }
    await delay(75);
  }
  throw Error(label + " 확인 시간 초과" + (last ? " · " + last.message : ""));
}
export async function launch(profile, windowed = false) {
  const chrome = process.env.ZSJ_CHROME || path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe");
  const child = spawn(chrome, [...(windowed ? [] : ["--headless=new"]), "--window-size=1320,900",
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--disable-background-networking", "--disable-component-update", "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "about:blank"],
    {windowsHide:!windowed, stdio:["ignore","ignore","ignore","pipe","pipe"]});
  const exited = once(child, "exit");
  const pending = new Map(), decoder = new StringDecoder("utf8");
  let serial = 0, buffer = "";
  function send(method, params = {}, sessionId) {
    return new Promise((resolve,reject) => {
      const id = ++serial;
      const timer = setTimeout(() => { pending.delete(id); reject(Error(method + " timeout")); }, 8000);
      pending.set(id, reply => { clearTimeout(timer); reply.error ? reject(Error(method + " · " + reply.error.message)) : resolve(reply.result); });
      child.stdio[3].write(JSON.stringify({id,method,params,sessionId}) + "\0");
    });
  }
  const exceptions = [];
  child.stdio[4].on("data", chunk => {
    buffer += decoder.write(chunk);
    let end;
    while ((end = buffer.indexOf("\0")) !== -1) {
      const reply = JSON.parse(buffer.slice(0,end));
      buffer = buffer.slice(end+1);
      if (reply.id) { pending.get(reply.id)?.(reply); pending.delete(reply.id); }
      if (reply.method === "Runtime.exceptionThrown") exceptions.push(reply.params.exceptionDetails.exception?.description || reply.params.exceptionDetails.text);
      if (reply.method === "Fetch.requestPaused") {
        const {requestId, request} = reply.params;
        const html = fixture(request.url);
        const job = html ? send("Fetch.fulfillRequest", {requestId,responseCode:200,
          responseHeaders:[{name:"Content-Type",value:"text/html; charset=utf-8"}],body:Buffer.from(html).toString("base64")}, reply.sessionId)
          : send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"},reply.sessionId);
        job.catch(() => {}); // A closing target can release its paused request.
      }
    }
  });
  const targets = async () => (await send("Target.getTargets",{filter:[{}]})).targetInfos;
  const attach = async id => (await send("Target.attachToTarget",{targetId:id,flatten:true})).sessionId;
  async function evaluate(session, expression, gesture = false) {
    const result = await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true,userGesture:gesture},session);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function close() {
    if (child.exitCode === null && child.signalCode === null) {
      try { await send("Browser.close"); } catch { child.kill(); }
      await exited;
    }
  }
  try {
    const version = (await send("Browser.getVersion")).product;
    const {id} = await send("Extensions.loadUnpacked",{path:root});
    const origin = "chrome-extension://" + id;
    await send("Target.setDiscoverTargets",{discover:true});
    async function newTab(newWindow = false, first = false) {
      const targetId = first ? (await targets()).find(t=>t.type === "page" && t.url === "about:blank").targetId :
        (await send("Target.createTarget",{url:"about:blank",newWindow})).targetId;
      const session = await attach(targetId);
      await send("Fetch.enable",{patterns:[{urlPattern:"https://*/*"},{urlPattern:"http://*/*"}]},session);
      async function go(room, tag) {
        const url = room ? roomUrl(room) + (tag === "second" ? "?view=second" : "") : "about:blank";
        await send("Page.navigate",{url},session);
        await wait(()=>evaluate(session,'location.href === ' + JSON.stringify(url) + ' && document.readyState === "complete"'),"방 이동");
      }
      async function openPopup() {
        const expectedUrl = await evaluate(session,"location.href");
        const old = (await targets()).find(t=>t.type !== "tab" && t.url === origin + "/popup.html");
        if (old) { await send("Target.closeTarget",{targetId:old.targetId}); await wait(async()=>!(await targets()).some(t=>t.targetId===old.targetId),"팝업 닫기"); }
        await send("Page.bringToFront",{},session);
        const tab = await wait(async()=>(await targets()).find(t=>t.type==="tab" && t.url===expectedUrl),"탭");
        await send("Extensions.triggerAction",{id,targetId:tab.targetId});
        const popupTarget = await wait(async()=>(await targets()).find(t=>t.type!=="tab" && t.url===origin+"/popup.html"),"팝업");
        const p = await attach(popupTarget.targetId);
        await wait(()=>evaluate(p,'document.readyState==="complete" && !document.querySelector("#open-journal").disabled'),"도감 버튼");
        return p;
      }
      async function panel() {
        const p = await openPopup();
        const tabId = await evaluate(p,"journalTab");
        await evaluate(p,'document.querySelector("#open-journal").click()',true).catch(()=>{});
        const target = await wait(async()=>(await targets()).find(t=>t.type!=="tab" && t.url.startsWith(origin+"/journal/panel.html?tab="+tabId+"&")),"Chrome 사이드 패널");
        const view = await attach(target.targetId);
        await send("Runtime.enable",{},view);
        return {view,targetId:target.targetId,tabId};
      }
      return {targetId,session,go,openPopup,panel};
    }
    return {id,origin,version,targets,attach,send,evaluate,newTab,close,exceptions,exited};
  } catch (error) { await close(); throw error; }
}
