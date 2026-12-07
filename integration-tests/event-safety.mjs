import assert from "node:assert/strict";
import {wait} from "./chrome.mjs";

const roomId = "synthetic-a";
const read = page => page('fixture.read("synthetic-a")');
const saves = page => page("fixture.calls.save");
const send = (page, event) => page("fixture.dispatch(" + JSON.stringify(event) + ")");
function select(slot, order, candidateId, eventVersion, expectedRevision) {
  const speaker = "발화자" + candidateId;
  return {type:"select", roomId, slotId:slot, order, candidateId, version:1, eventVersion,
    eventId:slot + "-" + eventVersion, expectedRevision, isSelected:true, isComplete:true, isPreview:false,
    composition:"complete", utterances:[{utteranceId:"line",order:1,speakerRole:"character",
      speakerName:speaker,speakerKey:slot + speaker,text:"나는 20세다."}]};
}
async function reload(page) {
  await page('fixture.previousSession=fixture.session; document.getElementById("retry").click()');
  await wait(()=>page('fixture.previousSession!==fixture.session && !!document.querySelector(".screen-list")'),"최신 방 재조회");
}

async function manualLostReply(page) {
  const before = await read(page), calls = await saves(page);
  await page('fixture.click(document.querySelector(".entry-card")?"새 개체":"첫 개체 등록");' +
    'document.querySelector(".entry-form [required]").value="수동 확인";' +
    'fixture.fault={op:"lostReply",afterCommit:()=>new Promise(resolve=>{fixture.release=resolve})}; fixture.click("등록")');
  await wait(()=>page('typeof fixture.release==="function"'),"커밋 후 응답 대기");
  assert.equal(await page('document.querySelector(".panel-footer [role=status]").textContent'),"저장하고 있습니다.");
  await page('document.querySelector(".close-button").click()');
  assert.equal(await page('document.querySelector("#feedback").textContent'),"저장이 끝난 뒤 닫아 주세요.");
  await page('fixture.release(); delete fixture.release');
  await wait(()=>page('!!document.querySelector(".screen-detail, .save-notice")'),"저장 완료 표시");
  const saved = await read(page);
  assert.equal(saved.revision,before.revision+1);
  assert.equal(saved.entries.filter(e=>e.name==="수동 확인").length,1);
  assert.equal(await saves(page),calls+1);
  assert.equal(await page('document.querySelector(".panel-footer [role=status]").textContent'),"개체를 등록했습니다.");
  assert.equal(await page('document.querySelector("#feedback").textContent'),"");
  assert.equal(await page('document.querySelector(".screen-detail .page-title")?.textContent ?? null'),"수동 확인",
    "저장 완료 뒤 응답 유실 시 실제 커밋된 수동 항목을 표시해야 한다");
  await page('fixture.click("수정"); document.querySelector(".entry-form [required]").value="수동 수정"');
  const prompt = await page(`(() => {
    const original = window.confirm;
    let asked;
    window.confirm = message => { asked = message; return false; };
    try { document.querySelector(".close-button").click(); } finally { window.confirm = original; }
    return asked;
  })()`);
  assert.match(prompt,/저장하지 않은 편집/);
  assert.equal(await page('document.querySelector(".entry-form [required]").value'),"수동 수정");
  assert.equal(await page('fixture.handlers.captureDraft().revision'),saved.revision);
  await page('fixture.click("변경 저장")');
  await wait(()=>page('document.querySelector(".screen-detail .page-title")?.textContent==="수동 수정"'),"같은 세션에서 다음 편집");
  assert.equal(await page('document.querySelector(".panel-footer [role=status]").textContent'),"변경 사항을 저장했습니다.");
  assert.equal((await read(page)).revision,before.revision+2);
}

async function eventLostReply(page) {
  const before = await read(page), calls = await saves(page);
  const a = select("reply",1,"A",1,before.revision);
  await page('fixture.fault={op:"lostReply"}');
  const result = await send(page,a);
  const saved = await read(page);
  assert.equal(saved.revision,before.revision+1);
  assert.ok(saved.timeline.eventIds.includes(a.eventId));
  assert.equal(saved.entries.find(e=>e.speakerKey==="reply발화자A").details[0].value,"20세");
  assert.ok(!result.some(row=>row.status==="error"),"실제 커밋된 사건 완료 표시");
  const b = select("reply",1,"B",2,saved.revision);
  await send(page,b);
  const atB = await read(page);
  assert.equal(atB.revision,before.revision+2);
  assert.equal(atB.timeline.slots.find(s=>s.slotId==="reply").candidateId,"B");
  assert.ok((await send(page,a)).some(row=>row.status==="duplicate"));
  await reload(page);
  const delayed = {...a, eventId:"delayed", eventVersion:3};
  assert.ok((await send(page,delayed)).some(row=>row.status==="held"));
  assert.equal(await saves(page),calls+2);
  assert.deepEqual(await read(page),atB);
}

async function immutableRetry(page) {
  const before = await read(page), calls = await saves(page);
  const a = select("retry",2,"A",1,before.revision);
  await page("fixture.issued="+JSON.stringify(a)+'; fixture.fault={op:"write",fail:true}; void 0');
  const failed = await page("fixture.dispatch(fixture.issued)");
  assert.ok(failed.some(row=>row.status==="error"));
  assert.equal(await page('document.querySelector(".save-notice p").textContent'),"저장 완료를 확인할 수 없습니다. 다시 시도해 주세요.");
  assert.deepEqual(await read(page),before);
  await page('Object.assign(fixture.issued,{eventId:"mutated",eventVersion:99,expectedRevision:9999});' +
    'fixture.issued.utterances[0].text="나는 99세다."; fixture.click("저장 다시 시도")');
  await wait(()=>page('!fixture.handlers.isSaving()'),"원래 사건 재시도");
  const after = await read(page);
  assert.equal(after.revision,before.revision+1,"재시도는 최초 발급 시점의 revision을 사용해야 한다");
  assert.equal(await saves(page),calls+2);
  assert.equal(after.timeline.eventIds.includes("mutated"),false);
  const slot = after.timeline.slots.find(s=>s.slotId==="retry");
  assert.equal(slot.eventId,a.eventId);
  assert.equal(slot.eventVersion,1);
  assert.equal(after.entries.find(e=>e.speakerKey==="retry발화자A").details[0].value,"20세");
}

async function otherWriteAfterCommit(page) {
  const before = await read(page);
  // A second writer uses its own IDB transaction after the first has completed.
  await page(`fixture.fault={op:"lostReply",async afterCommit(storage,saved){
    const other=ZetaJournal.createMemoryStore(saved);
    other.add({name:"다른 쓰기", details:[]});
    await storage.saveRoom(saved.roomId,other.snapshot(),saved.revision);
  }}; void 0`);
  const a = select("race",3,"A",1,before.revision);
  const failed = await send(page,a);
  assert.ok(failed.some(row=>row.status==="error"));
  const latest = await read(page);
  assert.equal(latest.revision,before.revision+2);
  assert.ok(latest.timeline.eventIds.includes(a.eventId));
  assert.equal(latest.entries.filter(e=>e.name==="다른 쓰기").length,1);
  assert.equal(await page('document.querySelector(".save-notice button")?.textContent'),"최신 데이터 다시 불러오기");
  assert.equal(await page('document.querySelector(".save-notice p").textContent'),"다른 탭이나 창에서 기록이 변경되었습니다. 최신 기록을 불러와 주세요.");
  await reload(page);
  assert.ok(await page('[...document.querySelectorAll(".entry-name")].some(e=>e.textContent==="다른 쓰기")'));
  assert.ok((await send(page,a)).some(row=>row.status==="duplicate"));
  assert.deepEqual(await read(page),latest);

  // The next revision alone does not prove which writer's payload committed.
  const outcome = await page(`(async () => {
    const storage = ZetaJournal.createRoomStorage();
    const base = await storage.loadRoom("synthetic-a");
    const session = ZetaJournal.createRoomSession({...storage, async saveRoom(id, proposed, expected) {
      const peer = ZetaJournal.createMemoryStore(base);
      peer.add({name:"경쟁 작성자", details:[]});
      await storage.saveRoom(id, peer.snapshot(), expected);
      throw Error("synthetic ambiguous write");
    }}, base);
    try { await session.commit(store => store.add({name:"저장되지 않은 초안", details:[]})); }
    catch (error) { return {code:error.code, revision:session.revision}; }
  })()`);
  assert.deepEqual(outcome,{code:"conflict", revision:latest.revision});
  const won = await read(page);
  assert.equal(won.revision,latest.revision+1);
  assert.ok(won.entries.some(e=>e.name==="경쟁 작성자"));
  assert.ok(!won.entries.some(e=>e.name==="저장되지 않은 초안"));
}

export async function exerciseEventSafety(page) {
  const failures = [];
  for (const [label, check] of [
    ["수동 등록 완료 응답 유실과 후속 편집",manualLostReply],
    ["사건 완료 응답 유실, 원본 재전달, 오래된 승인",eventLostReply],
    ["저장 전 중단 후 재시도의 사건·본문·기준 revision 고정",immutableRetry],
    ["완료 응답 유실과 후속 독립 커밋의 충돌",otherWriteAfterCommit]
  ]) {
    await reload(page);
    try { await check(page); console.log("PASS " + label); }
    catch (error) { console.error("FAIL " + label + " · " + error.message); failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, "사건 처리 안전성 검사 실패");
}
