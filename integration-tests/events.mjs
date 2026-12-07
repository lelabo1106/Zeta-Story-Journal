import assert from "node:assert/strict";
import {wait} from "./chrome.mjs";

export async function exerciseEvents(page) {
  const roomId = "synthetic-a";
  const read = () => page('fixture.read("synthetic-a")');
  const character = {speakerName:"단비",speakerKey:"dawn",speakerRole:"character"};
  const make = (order,text,fields={}) => ({type:"select",roomId,slotId:"position-"+order,order,
    eventId:"event-"+order, eventVersion:1,candidateId:"a",version:1,text,
    ...character,isSelected:true,isComplete:true,isPreview:false,...fields});
  const send = (input, fields={}) => page("fixture.dispatch("+JSON.stringify(input)+","+JSON.stringify(fields)+")");
  const person = room => room.entries.find(e=>e.speakerKey==="dawn");
  const fact = (room,label) => person(room).details.find(d=>d.label===label);
  const first = make(1,"내 나이는 20세다. 내 직업은 기사다.");
  const sample = {type:"result",room:roomId,result:{total:4,selected:2,excluded:2,speaker:null,body:"합성…"},screen:{state:"ready"}};
  const before = await read(), calls = await page("fixture.calls");
  assert.equal(await page("JournalInput.createAdapter(()=>fixture.context)("+JSON.stringify(sample)+",fixture.session).then(x=>x.kind)"),"diagnostic");
  assert.equal(await page("JournalInput.createAdapter(()=>fixture.context)("+JSON.stringify(first)+",fixture.session).then(x=>x.kind)"),"held");
  for (const [input,metadata] of [
    [first,{fullText:false}], [{...first,speakerRole:null},{}], [{...first,slotId:""},{}],
    [{...first,candidateId:""},{}], [{...first,isComplete:null},{}], [{...first,isSelected:null},{}],
    [{...first,isPreview:true},{}], [first,{completeObservation:false}], [first,{generation:-1}],
    [{...first,roomId:"synthetic-b"},{}], [{type:"delete",roomId,slotId:first.slotId,order:1,eventId:"del",eventVersion:2},{}],
    [{roomId,text:"old",...character,isSelected:true,isComplete:true,isPreview:false},{contract:"legacy"}]
  ]) assert.equal((await send(input,metadata)).kind,"held");
  assert.deepEqual(await page("fixture.calls"),calls);
  assert.deepEqual(await read(),before);
  console.log("PASS C 진단·실서비스 및 12개 불완전/오래된 입력 · 엔진 0회, 저장 0회, revision 불변");

  await send(first);
  const base = await read();
  assert.equal(fact(base,"나이").value,"20세");
  const detailId = fact(base,"직업").id;
  const second = make(2,"이제 내 직업은 연금술사다.");
  await send(second);
  let current = await read();
  assert.equal(fact(current,"직업").value,"연금술사");
  assert.equal(fact(current,"직업").id,detailId);
  assert.equal(fact(current,"직업").history[0].value,"기사");
  const replacement = {...second,candidateId:"b",text:"이제 내 직업은 마법사다.",eventId:"regen",eventVersion:2};
  await send(replacement);
  assert.equal(fact(await read(),"직업").value,"마법사");
  await send({...second,eventId:"reselect",eventVersion:3});
  assert.equal(fact(await read(),"직업").value,"연금술사");
  await send({...second,type:"edit",text:"이제 내 직업은 약사다.",version:2,eventVersion:4,eventId:"edit"});
  assert.equal(fact(await read(),"직업").value,"약사");
  const deletion={type:"delete",roomId,order:2,slotId:second.slotId,eventId:"delete",eventVersion:5,confirmed:true};
  await send(deletion);
  current = await read();
  assert.equal(fact(current,"직업").value,"기사");
  await send(deletion);
  assert.deepEqual(await read(),current);
  const years = make(3,"단비에게 2년이 흘렀다.",{speakerRole:"narrator",speakerName:null,speakerKey:null,
    targetKeys:["dawn"],ageProgressionConfirmed:true});
  await send(years);
  assert.equal(fact(await read(),"나이").value,"22세");
  const unclear=make(4,"이후 3년이 지났다.",{speakerRole:"narrator",speakerName:null,speakerKey:null});
  await send(unclear);
  assert.equal(fact(await read(),"나이").value,"22세");
  const form = 'document.querySelector(\'.age-choice[data-slot-id="position-4"]\')';
  assert.equal(await page(form+'.querySelector("input").checked'),false);
  await page(form+'.querySelector("input").click();'+form+'.querySelector("[data-action=confirm]").click()');
  await wait(async()=>fact(await read(),"나이").value==="25세","대상 직접 적용");
  await page(form+'.querySelector("[data-action=cancel]").click()');
  await wait(async()=>fact(await read(),"나이").value==="22세","대상 취소");
  await send({...first,type:"edit",text:"내 나이는 19세다. 내 직업은 기사다.",eventVersion:2,version:2,eventId:"edit-baseline"});
  assert.equal(fact(await read(),"나이").value,"21세");
  await send(make(5,"내 직업은 사서다.",{speakerKey:"other-dawn"}));
  current=await read();
  assert.equal(current.entries.filter(e=>e.name==="단비").length,2);
  assert.notEqual(person(current).id,current.entries.find(e=>e.speakerKey==="other-dawn").id);
  await page('document.querySelectorAll(".entry-card")[[...document.querySelectorAll(".entry-name")].findIndex(n=>n.textContent==="단비")].click()');
  assert.equal(await page('!!document.querySelector(".age-calculation")'),true);
  await page('fixture.click("수정"); [...document.querySelectorAll(".detail-row")].find(row=>row.elements.label.value==="직업").elements.value.value="수동 직업"; fixture.click("변경 저장")');
  await wait(async()=>fact(await read(),"직업").source==="manual","수동 수정");
  await send(make(6,"이제 내 직업은 모험가다."));
  assert.equal(fact(await read(),"직업").value,"수동 직업");
  await page('fixture.click("수정"); [...document.querySelectorAll(".detail-row")].find(row=>row.elements.label.value==="직업").querySelector(".row-remove").click(); fixture.click("변경 저장")');
  await wait(async()=>!fact(await read(),"직업"),"수동 항목 삭제");
  await send(make(7,"내 직업은 기사다."));
  assert.equal(fact(await read(),"직업"),undefined);
  // Remove the other namesake at the UI and prove that a later event cannot revive it.
  await page('fixture.click("전체 목록"); [...document.querySelectorAll(".entry-card")].filter(n=>n.querySelector(".entry-name").textContent==="단비").at(-1).click(); fixture.click("개체 삭제"); fixture.click("삭제 확인")');
  await wait(async()=>!(await read()).entries.some(e=>e.speakerKey==="other-dawn"),"개체 삭제");
  await send(make(8,"내 직업은 사서다.",{speakerKey:"other-dawn"}));
  assert.equal((await read()).entries.some(e=>e.speakerKey==="other-dawn"),false);
  console.log("PASS D 자동 등록·동명 구분·재생성/재선택/수정/확정 삭제·중복·수동 보호·나이 자동/선택/취소/재계산");
}
