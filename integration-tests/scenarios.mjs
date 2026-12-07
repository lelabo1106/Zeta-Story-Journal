import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {wait} from "./chrome.mjs";
import {instrument} from "./instrument.mjs";
import {exerciseEvents} from "./events.mjs";
import {exerciseMulti, exerciseConcurrency, exerciseNavigation} from "./multi.mjs";

export async function observe(browser,panel) {
  const page = js=>browser.evaluate(panel.view,js);
  await browser.send("Page.enable",{},panel.view);
  await browser.send("Page.addScriptToEvaluateOnNewDocument",{source:"("+instrument.toString()+")()"},panel.view);
  await browser.send("Page.reload",{},panel.view);
  try { await wait(()=>page('!!window.fixture?.handlers && !!document.querySelector(".screen-list")'),"패널 계측"); }
  catch (error) {
    console.error(await page('({screen:document.body.innerText, fixture:Object.keys(window.fixture||{}),ready:document.readyState})'),browser.exceptions);
    throw error;
  }
  return page;
}
const cards='[...document.querySelectorAll(".entry-name")].map(n=>n.textContent)';
async function room(page,id) {
  await wait(()=>page('fixture.context?.roomId==='+JSON.stringify(id)+' && document.querySelector("#room-state").hidden && !document.querySelector("#journal-panel").hidden'),id+" 패널");
}
async function draft(page, name) {
  await page('if(!document.querySelector(".screen-list")) fixture.click("전체 목록"); fixture.click(document.querySelector(".entry-card")?"새 개체":"첫 개체 등록"); document.querySelector(".entry-form [required]").value='+JSON.stringify(name));
}
async function save(page) {
  await page('fixture.click("등록")');
  await wait(()=>page('!!document.querySelector(".screen-detail")'),"등록 완료");
}
async function add(page,name) { await draft(page,name); await save(page); }
async function reload(page) {
  await page('document.getElementById("retry").click()');
  await wait(()=>page('document.querySelector("#room-state").hidden && !!document.querySelector(".panel-page")'),"재조회");
}
export async function exercise(browser,tab,first,widthBefore,windowed) {
  let panel=first;
  let page=await observe(browser,panel);
  const host=js=>browser.evaluate(tab.session,js);
  const read=id=>page("fixture.read("+JSON.stringify(id)+")");
  await add(page,"수동 A");
  let snapshot = await read("synthetic-a");
  assert.equal(snapshot.entries[0].name,"수동 A");
  assert.equal(snapshot.revision,1);
  await page('document.querySelector(".close-button").click()');
  await wait(async()=>!(await browser.targets()).some(t=>t.targetId===panel.targetId),"네이티브 패널 닫기");
  panel = await tab.panel();
  page = await observe(browser,panel);
  assert.deepEqual(await page(cards),["수동 A"]);
  const layout=await page('(()=>{const r=document.getElementById("journal-panel").getBoundingClientRect();return {w:r.width,h:r.height,viewport:innerWidth,scroll:document.documentElement.scrollWidth};})()');
  assert.ok(layout.w>0 && layout.h>0 && layout.scroll<=layout.viewport,JSON.stringify(layout));
  let widthAfter=await host("innerWidth");
  for (let i=0; i<12 && widthAfter===widthBefore; i++) { await delay(80); widthAfter=await host("innerWidth"); }
  if (widthAfter === widthBefore) {
    const {windowId,bounds} = await browser.send("Browser.getWindowForTarget",{targetId:tab.targetId});
    await browser.send("Browser.setWindowBounds",{windowId,bounds:{width:bounds.width-240}});
    widthAfter = await wait(async()=>{const w=await host("innerWidth");return w<widthBefore && w;},"열린 패널에서 창 너비 변경");
    console.log("INFO 패널 개방만으로는 탭 너비가 달라지지 않아 열린 상태에서 Chrome 창을 줄였습니다.");
  }
  const popup=await tab.openPopup();
  const ui=js=>browser.evaluate(popup,js);
  await ui('document.querySelector("#connect").click()');
  const frame=await wait(async()=>(await browser.targets()).find(t=>t.type==="iframe" && t.url.includes("/fixture/synthetic-a")),"합성 대화 프레임");
  const child=await browser.attach(frame.targetId);
  if (windowed && await host("document.visibilityState") === "hidden") {
    await wait(()=>ui('document.querySelector("#frame").textContent==="연결 보류" && document.querySelector("#status").textContent.includes("표시된 대화방")'),"가려진 Chrome 창의 진단 차단");
    assert.equal(await ui('document.querySelector("#sample").disabled && document.querySelector("#readout").hidden'),true);
    assert.equal((await ui('requestScreenDiagnostic()')).blocked,true);
    console.log("PASS E 창 모드 · OS에서 숨겨진 합성 탭의 본문 검사 차단");
  } else {
    await wait(()=>ui('!document.querySelector("#sample").disabled'),"패널 개방 후 ready");
    assert.equal((await ui('requestScreenDiagnostic()')).blocked,false);
    await ui('document.querySelector("#sample").click()');
    await wait(()=>ui('!document.querySelector("#readout").hidden'),"패널 개방 후 수동 표본");
    assert.equal(await ui('document.getElementById("body").textContent'),"합성 문장 synthetic-a");
    await browser.evaluate(child,'document.querySelector("button").disabled=true');
    await wait(()=>ui('document.querySelector("#screen").dataset.state==="generating" && document.querySelector("#readout").hidden'),"위험 상태");
    await browser.evaluate(child,'document.querySelector("button").disabled=false');
    console.log("PASS E 표시된 합성 탭의 수동 본문 검사·생성 중 차단");
  }
  assert.deepEqual(await read("synthetic-a"),snapshot);
  assert.deepEqual(await host("indexedDB.databases()"),[]);
  assert.deepEqual(await browser.evaluate(child,"indexedDB.databases()"),[]);
  await ui('window.close()').catch(()=>{});
  console.log("PASS A/E 수동 저장·패널 닫기와 재개방 · viewport "+widthBefore+"→"+widthAfter+" · 두 웹 출처 DB 0개");

  await draft(page,"A 전용 초안");
  await host('history.pushState({}, "", "/ko/rooms/synthetic-b")');
  await room(page,"synthetic-b");
  assert.deepEqual(await page(cards),[]);
  assert.equal(await page('!!document.querySelector(".entry-form")'),false);
  await host('history.pushState({}, "", "/ko/rooms/synthetic-a")');
  await room(page,"synthetic-a");
  assert.equal(await page('document.querySelector(".entry-form [required]").value'),"A 전용 초안");
  await page('fixture.click("취소")');
  // Hold a completed A read while B independently mounts.
  await page('fixture.fault={op:"read"}; document.getElementById("retry").click()');
  await wait(()=>page('typeof fixture.release==="function"'),"지연된 읽기");
  await host('history.pushState({}, "", "/ko/rooms/synthetic-b")');
  await room(page,"synthetic-b");
  await page('fixture.release(); delete fixture.release');
  assert.deepEqual(await page(cards),[]);
  // 4.1 runs only through its own legacy contract, in a fresh room.
  await page('(async()=>{const s=ZetaJournal.createRoomStorage();fixture.legacy=ZetaJournal.createRoomSession(s,await s.loadRoom("synthetic-b"));})()');
  const legacy={roomId:"synthetic-b",messageId:"legacy-1",speakerRole:"character",speakerName:"봄",speakerKey:"spring",text:"내 나이는 18세다.",isSelected:true,isComplete:true,isPreview:false};
  const dispatch='fixture.dispatch('+JSON.stringify(legacy)+',{contract:"legacy"})';
  await page(dispatch);
  const written=await read("synthetic-b");
  assert.equal(written.schemaVersion,2);
  await page(dispatch);
  assert.deepEqual(await read("synthetic-b"),written);
  await host('history.pushState({}, "", "/ko/rooms/synthetic-a")');
  await room(page,"synthetic-a");
  await draft(page,"늦게 저장한 A");
  await page('fixture.fault={op:"write"};fixture.click("등록")');
  await wait(()=>page('typeof fixture.release==="function"'),"진행 중 쓰기");
  await host('history.pushState({}, "", "/ko/rooms/synthetic-b")');
  await room(page,"synthetic-b");
  await page('fixture.release(); delete fixture.release');
  await wait(async()=>(await read("synthetic-a")).entries.some(e=>e.name==="늦게 저장한 A"),"옛 방 저장");
  assert.deepEqual(await read("synthetic-b"),written);
  assert.deepEqual(await page(cards),["봄"]);
  await host('history.pushState({}, "", "/ko/rooms/synthetic-a")');
  await room(page,"synthetic-a");
  await draft(page,"재시도한 A");
  snapshot=await read("synthetic-a");
  await page('fixture.fault={op:"write",fail:true};fixture.click("등록")');
  await wait(()=>page('!!document.querySelector(".save-notice button")'),"실패 안내");
  assert.equal(await page('document.querySelector(".entry-form [required]").value'),"재시도한 A");
  assert.deepEqual(await read("synthetic-a"),snapshot);
  await page('fixture.click("저장 다시 시도")');
  await wait(()=>page('!!document.querySelector(".screen-detail")'),"쓰기 복구");
  await page('fixture.fault={op:"read",fail:true};document.getElementById("retry").click()');
  await wait(()=>page('document.querySelector("#message").textContent.includes("불러오지 못")'),"읽기 실패");
  assert.equal(await page('document.querySelector("#journal-panel").hidden'),true);
  await reload(page);
  console.log("PASS B A→B→A·초안 귀속·지연 읽기 폐기·진행 중 A 쓰기 격리·트랜잭션 중단/재시도·읽기 복구 · 별도 4.1 계약");

  await exerciseEvents(page);
  await exerciseMulti(page);
  await exerciseNavigation(page, host, room);
  // Two real windows keep each tab active while both panels edit the same revision.
  const other = await browser.newTab(true);
  await other.go("synthetic-a","second");
  const otherPanel=await other.panel();
  const peer=await observe(browser,otherPanel);
  await room(peer,"synthetic-a");
  await exerciseConcurrency(page,peer);
  await draft(peer,"경쟁 B");
  await draft(page,"경쟁 A");
  await save(page);
  await peer('fixture.click("등록")');
  await wait(()=>peer('!!document.querySelector(".save-notice") && document.querySelector(".save-notice").textContent.includes("다른 탭")'),"동일 방 충돌");
  assert.equal(await peer('document.querySelector(".entry-form [required]").value'),"경쟁 B");
  assert.equal((await read("synthetic-a")).entries.some(e=>e.name==="경쟁 B"),false);
  await browser.evaluate(other.session,'history.pushState({}, "", "/ko/rooms/synthetic-b")');
  await room(peer,"synthetic-b");
  await Promise.all([add(page,"별도 저장 A"),add(peer,"별도 저장 B")]);
  assert.ok((await read("synthetic-a")).entries.some(e=>e.name==="별도 저장 A"));
  assert.ok((await read("synthetic-b")).entries.some(e=>e.name==="별도 저장 B"));
  const oldSession=await page("fixture.context.session");
  const worker=(await browser.targets()).find(t=>t.url===browser.origin+"/background.js");
  await browser.send("Target.closeTarget",{targetId:worker.targetId});
  await wait(()=>page('fixture.context && fixture.context.session!=='+JSON.stringify(oldSession)+' && !document.querySelector("#journal-panel").hidden'),"워커 재시작·새 세션");
  await browser.send("Target.closeTarget",{targetId:other.targetId});
  await wait(async()=>!(await browser.targets()).some(t=>t.targetId===otherPanel.targetId),"탭 종료와 패널 해제");
  const expected=await read("synthetic-a");
  const owningWindow = await page("fixture.context.windowId");
  const away = await page('chrome.tabs.create({url:"about:blank",active:true,windowId:'+owningWindow+'}).then(t=>t.id)');
  await wait(async()=>!(await browser.targets()).some(t=>t.targetId===panel.targetId) ||
    await page('document.getElementById("journal-panel").hidden'),"비활성 탭의 도감 잠금");
  const workerTarget=(await browser.targets()).find(t=>t.url===browser.origin+"/background.js");
  const workerSession=await browser.attach(workerTarget.targetId);
  await browser.evaluate(workerSession,"chrome.tabs.remove("+away+")");
  await browser.send("Page.bringToFront",{},tab.session);
  panel=await tab.panel();
  page=await observe(browser,panel);
  await room(page,"synthetic-a");
  assert.deepEqual(await read("synthetic-a"),expected);
  await tab.go(null);
  await wait(()=>page('document.querySelector("#journal-panel").hidden && !document.querySelector("#retry").hidden'),"방 없는 상태");
  assert.equal(await page('document.querySelector(".entry-name")'),null);
  assert.deepEqual(await read("synthetic-a"),expected);
  assert.deepEqual(browser.exceptions,[]);
  console.log("PASS B 다른 탭의 같은 방 충돌·초안 보존·다른 방 동시 저장·워커 재시작·탭 종료·미확인 방 잠금");
  return expected;
}
