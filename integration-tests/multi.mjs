import assert from "node:assert/strict";
import {wait} from "./chrome.mjs";
import {candidate, slotId, choices, canary, manualControls} from "./multi-fixture.mjs";

const read = (page, id = "synthetic-a") => page("fixture.read(" + JSON.stringify(id) + ")");
const send = (page, event, meta = {}) => page("fixture.dispatch(" + JSON.stringify(event) + "," + JSON.stringify(meta) + ")");
const entry = (room, key) => room.entries.find(item => item.speakerKey === key);
const detail = (room, key, label) => entry(room,key)?.details.find(item => item.label === label);
const value = (room, key, label) => detail(room,key,label)?.value;
const k = "multi-kyle", l = "multi-luna";
const proposals = page => page("fixture.session.listElapsed()");
function ages(room, kyle, luna) {
  assert.equal(value(room,k,"나이"),kyle);
  assert.equal(value(room,l,"나이"),luna);
}
function branch(order, name, fields = {}) {
  const event = candidate("a", 1);
  const utterances = ["first","second"].map((part,index) => ({
    utteranceId:part, order:index+1, speakerRole:"character", speakerName:name + part,
    speakerKey:name + part, text:"내 직업은 기사다."
  }));
  return {...event, slotId:"atomic-" + order, order, eventId:"atomic-" + order, utterances, ...fields};
}
function checkBranch(room, name, present) {
  for (const suffix of ["first","second"]) assert.equal(value(room,name + suffix,"직업"),present ? "기사" : undefined);
}
async function changed(page, event) {
  const revision = (await read(page)).revision;
  const saves = await page("fixture.calls.save");
  const result = await send(page,event);
  const room = await read(page);
  assert.equal(room.revision,revision+1,event.eventId + " " + JSON.stringify(result));
  assert.equal(await page("fixture.calls.save"),saves+1);
  return room;
}
async function unchanged(page, event, before, meta) {
  const saves = await page("fixture.calls.save");
  const result = await send(page,event,meta);
  assert.deepEqual(await read(page),before,event.eventId + " " + JSON.stringify(result));
  assert.equal(await page("fixture.calls.save"),saves);
  return result;
}
async function choose(page, id, person, position = slotId) {
  const room = await read(page);
  const selector = '.age-choice[data-slot-id="' + position + '"][data-utterance-id="' + id + '"]';
  const el = 'document.querySelector(' + JSON.stringify(selector) + ')';
  if (person) {
    for (const key of Array.isArray(person) ? person : [person]) {
      const input = 'input[value="' + entry(room,key).id + '"]';
      await page(el + '.querySelector(' + JSON.stringify(input) + ').click()');
    }
    await page(el + '.querySelector("[data-action=confirm]").click()');
  } else await page(el + '.querySelector("[data-action=cancel]").click()');
  return wait(async () => { const next = await read(page); return next.revision === room.revision+1 && next; }, "개별 경과 결정 " + id);
}
export async function installControls(page) {
  const samples = Object.fromEntries(["a","b","edit","delete"].map(key => [key,candidate(key,1)]));
  await page("(" + manualControls.toString() + ")(" + JSON.stringify(samples) + ")");
  assert.equal(await page('document.querySelectorAll("#multi-exercise button").length'),4);
}

export async function exerciseManual(page) {
  async function click(action) {
    const before = await read(page);
    const selector = '[data-fixture-action="' + action + '"]';
    await page("document.querySelector(" + JSON.stringify(selector) + ").click()");
    await wait(()=>page("!document.querySelector(" + JSON.stringify(selector) + ").disabled"),"합성 버튼 " + action);
    const room = await read(page);
    const status = await page('document.querySelector("#multi-exercise [role=status]").textContent');
    assert.equal(room.revision,before.revision+1,action + " " + status);
    return room;
  }
  let room = await click("a");
  ages(room,"25세","21세");
  const choiceText = await page('document.querySelector("#age-choices").innerText');
  assert.match(choiceText,/번째 발화/);
  assert.match(choiceText,/루나 · 목록 \d+번째/);
  for (const key of [k, l, slotId, ...choices]) assert.ok(!choiceText.includes(key));
  room = await choose(page,choices[0],k);
  ages(room,"26세","21세");
  room = await choose(page,choices[1],l);
  ages(room,"26세","22세");
  room = await choose(page,choices[0],null);
  ages(room,"25세","22세");
  await page('[...document.querySelectorAll(".entry-card")].find(e=>e.querySelector(".entry-name").textContent==="카일").click()');
  const proofLabels = await page('[...document.querySelectorAll(".evidence small")].map(node=>node.textContent).join(" ")');
  assert.match(proofLabels,/번째 발화/);
  for (const key of [room.roomId, k, slotId, "age.self"]) assert.ok(!proofLabels.includes(key));
  await page('fixture.click("수정"); [...document.querySelectorAll(".detail-row")].find(r=>r.elements.label.value==="직업").elements.value.value="직접 입력한 직업"; fixture.click("변경 저장")');
  await wait(async()=>value(await read(page),k,"직업")==="직접 입력한 직업","사용자 수동 수정");
  assert.equal(value(await click("b"),k,"직업"),"직접 입력한 직업");
  room = await click("a");
  ages(room,"25세","22세");
  assert.equal(value(room,k,"직업"),"직접 입력한 직업");
  room = await click("edit");
  ages(room,"23세","21세");
  assert.equal(value(room,k,"종족"),"엘프");
  assert.equal(value(room,k,"직업"),"직접 입력한 직업");
  room = await click("delete");
  assert.equal(value(room,k,"직업"),"직접 입력한 직업");
  assert.equal(entry(room,l),undefined);
  assert.equal((await proposals(page)).length,0);
  console.log("PASS 수동 연습 화면 · 네 버튼 A→B→A·수정·삭제, 경과 두 건 개별 결정·취소, 직접 수정값 유지");
}

export async function exerciseMulti(page) {
  const support = {type:"select",roomId:"synthetic-a",slotId:"multi-independent",order:100,eventId:"multi-independent",
    eventVersion:1,candidateId:"support",version:1,speakerName:"카일",speakerRole:"character",speakerKey:k,
    text:"내 직업은 기사다.",isSelected:true,isComplete:true,isPreview:false};
  const base = await changed(page,support);
  const scalar = structuredClone(entry(base,"dawn"));
  const a = candidate("a",1);
  const last = a.utterances.at(-1);
  const bad = patch => ({...a,utterances:[...a.utterances.slice(0,-1),{...last,...patch}]});
  const calls = await page("fixture.calls");
  for (const event of [bad({utteranceId:""}),bad({utteranceId:"job"}),bad({order:2}),bad({order:99}),
    bad({speakerRole:null}),bad({text:null}),bad({speakerRole:"character", speakerName:"다온", speakerKey:k}),
    {...a,composition:"unknown"},{...a,utterances:[]},
    {...a,isComplete:null},{...a,isSelected:false},{...a,isPreview:true},{...a,text:"단일 본문"}]) {
    assert.equal((await unchanged(page,event,base)).kind,"held");
  }
  for (const meta of [{completeObservation:false},{fullText:false},{generation:-1}]) {
    assert.equal((await unchanged(page,a,base,meta)).kind,"held");
  }
  assert.deepEqual(await page("fixture.calls"),calls);

  // Click the very same external button offered in --manual. The UI operates via
  // the actual adapter and mounts no demo entry points in the extension package.
  await installControls(page);
  await page('document.querySelector("[data-fixture-action=a]").click()');
  const initial = await wait(async()=>{const r=await read(page);return r.revision===base.revision+1 && r;},"수동 연습 버튼의 후보 등록");
  const recorded = initial.timeline.slots.find(item=>item.slotId===slotId);
  const delivered = {...a,eventId:recorded.eventId};
  assert.equal(await page("fixture.calls.save"),calls.save+1);
  assert.equal(initial.schemaVersion,5);
  assert.deepEqual(entry(initial,"dawn"),scalar);
  assert.equal(value(initial,k,"직업"),"연금술사");
  assert.equal(detail(initial,k,"직업").history.at(-1).value,"기사");
  assert.equal(value(initial,"multi-other-luna","직업"),"사서");
  assert.notEqual(entry(initial,l).id,entry(initial,"multi-other-luna").id);
  const guild = detail(initial,k,"소속");
  assert.deepEqual(guild.evidence.map(p=>[p.utteranceId,p.utteranceOrder]),[["guild-first",7],["guild-second",8]]);
  assert.ok(guild.evidence.every(p=>p.speakerKey===k && p.speakerName==="카일" && p.speakerRole==="character" &&
    p.roomId===a.roomId && p.slotId===a.slotId && p.candidateId==="A" && p.version===1 && p.ruleId && p.sentence==="나는 길드 소속이다."));
  assert.equal(JSON.stringify(initial).includes(canary),false);
  ages(initial,"25세","21세");
  await unchanged(page,delivered,initial);
  await unchanged(page,{...delivered,eventId:"repeat-observation",eventVersion:2},initial);
  const changedContents = structuredClone(delivered);
  changedContents.utterances[0].text = "나는 99세다.";
  const conflict = await unchanged(page,changedContents,initial);
  assert.ok(Array.isArray(conflict) && conflict.some(r=>["held","conflict"].includes(r.status)));
  console.log("PASS 7.5 A 복수 화자·동명·동일 본문 두 근거·발화별 명시 변경·미지원 문장·불완전 후보 전체 보류·단일 저장");

  const pending = (await proposals(page)).filter(p=>choices.includes(p.utteranceId));
  assert.equal(pending.length,2);
  assert.ok(pending.every(p=>p.mode==="pending"));
  let current = await choose(page,choices[0],k);
  ages(current,"26세","21세");
  assert.equal((await proposals(page)).find(p=>p.utteranceId===choices[1]).mode,"pending");
  const stale = {...pending[0],roomId:a.roomId,entryIds:[entry(current,l).id]};
  let staleResult = await page("fixture.session.applyAgeDecision(" + JSON.stringify(stale) + ")");
  assert.equal(staleResult.changed,false);
  assert.deepEqual(await read(page),current);
  current = await choose(page,choices[1],k);
  ages(current,"27세","21세");
  const proofIds = [...detail(current,k,"나이").history.flatMap(h=>h.evidence),...detail(current,k,"나이").evidence].map(p=>p.utteranceId);
  assert.ok(choices.every(id=>proofIds.includes(id)));
  current = await choose(page,choices[0],null);
  ages(current,"26세","21세");
  const beforeB = await proposals(page);
  const b = candidate("b",3);
  current = await changed(page,b);
  assert.equal(value(current,k,"직업"),"기사");
  assert.equal(entry(current,l),undefined);
  assert.equal(value(current,k,"소속"),undefined);
  assert.equal(value(current,"multi-b","직업"),"마법사");
  assert.equal((await proposals(page)).find(p=>p.slotId===slotId).mode,"pending");
  await unchanged(page,delivered,current);
  staleResult = await page("fixture.session.applyAgeDecision(" + JSON.stringify({...beforeB.find(p=>p.utteranceId===choices[1]),
    expectedRevision:current.revision,roomId:a.roomId,entryIds:[]}) + ")");
  assert.equal(staleResult.changed,false);
  assert.deepEqual(await read(page),current);
  current = await changed(page,candidate("a",4));
  ages(current,"26세","21세");
  assert.equal(entry(current,l).id,entry(initial,l).id);
  assert.equal(detail(current,k,"소속").id,guild.id);
  assert.equal(detail(current,k,"소속").evidence.length,2);
  assert.equal(entry(current,"multi-b"),undefined);
  const restored = (await proposals(page)).filter(p=>choices.includes(p.utteranceId));
  assert.deepEqual(restored.map(p=>p.mode),["cancelled","user"]);
  console.log("PASS 7.5 B/D A→B→A 전체 교체·독립 위치 유지·기준 나이 시점·동일 문장 경과 두 건·결정 개별 취소/복원·오래된 승인 차단");

  const edited = candidate("edit",5);
  current = await changed(page,edited);
  ages(current,"23세","21세");
  assert.equal(value(current,k,"종족"),"엘프");
  assert.equal(value(current,k,"직업"),"약사");
  assert.equal(value(current,k,"소속"),undefined);
  assert.equal(entry(current,"multi-other-luna"),undefined);
  assert.equal(detail(current,l,"나이").history[0].evidence[0].utteranceOrder,1);
  assert.deepEqual((await proposals(page)).filter(p=>choices.includes(p.utteranceId)).map(p=>p.mode),["pending"]);
  await unchanged(page,{...edited,version:1,eventId:"reverse-edit",eventVersion:6},current);
  await unchanged(page,{...edited,eventId:"conflicting-edit",eventVersion:6,
    utterances:edited.utterances.map((part,i)=>i?part:{...part,text:"나는 71세다."})},current);
  await unchanged(page,{...b,eventVersion:2,eventId:"stale-select"},current);
  assert.equal((await unchanged(page,{...candidate("delete",6),confirmed:false},current)).kind,"held");
  // Protect a manual value even when all of its compound evidence is withdrawn.
  const openKyle = '[...document.querySelectorAll(".entry-card")].find(e=>e.querySelector(".entry-name").textContent==="카일").click()';
  await page('if(!document.querySelector(".screen-list")) fixture.click("전체 목록");' + openKyle +
    ';fixture.click("수정"); [...document.querySelectorAll(".detail-row")].find(r=>r.elements.label.value==="종족").elements.value.value="사용자 종족"; fixture.click("변경 저장")');
  await wait(async()=>value(await read(page),k,"종족")==="사용자 종족","복수 발화 수동값 보호 준비");
  current = await changed(page,candidate("delete",6));
  assert.equal(value(current,k,"종족"),"사용자 종족");
  assert.equal(value(current,k,"직업"),"기사");
  assert.equal(value(current,k,"나이"),undefined);
  assert.equal(entry(current,l),undefined);
  assert.ok(!(await proposals(page)).some(p=>p.slotId===slotId));
  assert.deepEqual(entry(current,"dawn"),scalar);
  await page('fixture.click("전체 목록")');
  console.log("PASS 7.5 C/D 버전 수정 시 발화 추가·제거·순서·본문 교체 및 재승인, 확정 삭제 후 독립 근거·수동값 보존");
  await exerciseProtection(page);

  for (const [order,mode] of [[102,"analysis"],[103,"transaction"]]) {
    const event = branch(order,mode), before = await read(page);
    const saves = await page("fixture.calls.save");
    const visible = await page('[...document.querySelectorAll(".entry-name")].map(e=>e.textContent)');
    await page(mode==="analysis" ? "fixture.failSecondStatement()" : 'fixture.fault={op:"write",fail:true}');
    const result = await send(page,event);
    assert.ok(result.some(r=>r.status==="error"),JSON.stringify(result));
    assert.equal(await page("fixture.calls.save"),saves+(mode==="analysis" ? 0 : 1));
    assert.deepEqual(await read(page),before);
    assert.deepEqual(await page('[...document.querySelectorAll(".entry-name")].map(e=>e.textContent)'),visible);
    await page('fixture.click("저장 다시 시도")');
    const retry = await wait(async()=>{const r = await read(page); return r.revision===before.revision+1 && r;},mode+" 실패 후 한 번 확정");
    checkBranch(retry,mode,true);
    await unchanged(page,event,retry);
  }
  console.log("PASS 7.5 E 두 번째 발화 분석 예외·IndexedDB put 이후 중단, 실패 상태 UI/DB 불변·재시도 한 번 확정");
}

async function exerciseProtection(page) {
  const first = {speakerRole:"character",speakerKey:"protected",speakerName:"준호"};
  const second = {speakerRole:"character",speakerKey:"eligible",speakerName:"미나"};
  const event = {...candidate("a",1),order:109,slotId:"protected-ages",eventId:"protected-initial",
    utterances:[{...first,utteranceId:"base1",order:1,text:"나는 20세다. 내 직업은 기사다."},
      {...second,utteranceId:"base2",order:2,text:"나는 18세다."},
      {speakerRole:"narrator",speakerName:null,utteranceId:"years",order:3,text:"그로부터 2년이 흘렀다."}]};
  await changed(page,event);
  let room = await choose(page,"years",["protected","eligible"],event.slotId);
  assert.equal(value(room,"protected","나이"),"22세");
  assert.equal(value(room,"eligible","나이"),"20세");
  const open = '[...document.querySelectorAll(".entry-card")].find(e=>e.querySelector(".entry-name").textContent==="준호").click()';
  await page(open+'; fixture.click("수정"); const editedRows=[...document.querySelectorAll(".detail-row")]; editedRows.find(r=>r.elements.label.value==="나이").elements.value.value="40세"; editedRows.find(r=>r.elements.label.value==="직업").querySelector(".row-remove").click(); fixture.click("변경 저장")');
  await wait(async()=>value(await read(page),"protected","나이")==="40세","수동 기준 나이 저장");
  const b = {...event,candidateId:"B",eventId:"protected-b",eventVersion:2,utterances:[
    {speakerRole:"narrator",speakerName:null,utteranceId:"quiet",order:1,text:"창문에 바람이 분다."}]};
  await changed(page,b);
  room = await changed(page,{...event,eventId:"protected-a-again",eventVersion:3});
  assert.equal(value(room,"protected","나이"),"40세");
  assert.equal(value(room,"eligible","나이"),"20세");
  assert.equal(value(room,"protected","직업"),undefined);
  const scope = (await proposals(page)).find(p=>p.slotId===event.slotId);
  assert.ok(scope.eligibleIds.includes(entry(room,"eligible").id));
  assert.ok(!scope.eligibleIds.includes(entry(room,"protected").id));
  await page('if (!document.querySelector(".screen-list")) fixture.click("전체 목록");' + open + ';fixture.click("개체 삭제"); fixture.click("삭제 확인")');
  await wait(async()=>!entry(await read(page),"protected"),"개체 수동 삭제");
  await changed(page,{...b,eventVersion:4,eventId:"protected-b-repeat"});
  room = await changed(page,{...event,eventVersion:5,eventId:"protected-a-repeat"});
  assert.equal(entry(room,"protected"),undefined);
  assert.equal(value(room,"eligible","나이"),"20세");
  console.log("PASS 7.5 D/F 재선택 시 개체별 경과 재검증, 수동 나이·삭제한 상세·삭제한 개체 보호, 다른 적용 대상 유지");
}

export async function exerciseNavigation(page,host,room) {
  const event = branch(104,"move");
  const beforeA = await read(page), beforeB = await read(page,"synthetic-b");
  const calls = await page("fixture.calls.save");
  const settled = await page("fixture.settledEvents");
  await page('fixture.pauseAfterAnalysis(); void fixture.dispatch(' + JSON.stringify(event) + ')');
  await wait(()=>page('typeof fixture.release==="function"'),"후보 분석 직후 일시 정지");
  await host('history.pushState({}, "", "/ko/rooms/synthetic-b")');
  await room(page,"synthetic-b");
  await page('fixture.release(); delete fixture.release');
  await wait(async()=>await page("fixture.settledEvents")>settled,"옛 방 후보 처리 종료");
  assert.deepEqual(await read(page),beforeA);
  assert.deepEqual(await read(page,"synthetic-b"),beforeB);
  assert.equal(await page("fixture.calls.save"),calls);
  await host('history.pushState({}, "", "/ko/rooms/synthetic-a")');
  await room(page,"synthetic-a");
  checkBranch(await changed(page,event),"move",true);
  console.log("PASS 7.5 E 후보 분석 후 방 변경 시 두 방 불변, 되돌아와 재시도 시 전체 한 번 확정");
}

export async function exerciseConcurrency(page,peer) {
  const before = await read(page);
  const loser = branch(105,"peer"), winner = branch(106,"winner");
  await peer("fixture.fault={op:'write'}; globalThis.testAttempt=fixture.dispatch(" + JSON.stringify(loser) + "); void 0");
  await wait(()=>peer('typeof fixture.release==="function"'),"동일 방 후보 쓰기 대기");
  const winning = await changed(page,winner);
  assert.equal(winning.revision,before.revision+1);
  await peer("fixture.release(); delete fixture.release");
  const rejected = await peer("testAttempt");
  assert.ok(rejected.some(item=>item.status==="error" && item.text.includes("다른 탭")));
  assert.deepEqual(await read(peer),winning);
  checkBranch(winning,"peer",false);
  checkBranch(winning,"winner",true);
  await peer('fixture.click("최신 데이터 다시 불러오기")');
  await wait(()=>peer('!document.querySelector("#journal-panel").hidden && !document.querySelector(".save-notice") && document.querySelector("#room-state").hidden'),"충돌 후 재조회");
  const recovered = await changed(peer,loser);
  checkBranch(recovered,"peer",true);
  checkBranch(recovered,"winner",true);
  await page('document.getElementById("retry").click()');
  await wait(()=>page('fixture.session.list().some(e=>e.speakerKey==="peerfirst")'),"다른 창 후보 반영 후 최신 방");
  console.log("PASS 7.5 E 두 실제 탭의 후보 쓰기 충돌, 한 후보만 확정·패자 전체 재시도");
}
