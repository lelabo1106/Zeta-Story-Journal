// Local synthetic evidence. This module is only imported by the offline runner.
const character = (utteranceId, speakerName, speakerKey, text) =>
  ({utteranceId, speakerRole:"character", speakerName, speakerKey, text});
const narration = (utteranceId, text, fields = {}) =>
  ({utteranceId, speakerRole:"narrator", speakerName:null, text, ...fields});
const kyle = (id, text) => character(id, "카일", "multi-kyle", text);
const luna = (id, text) => character(id, "루나", "multi-luna", text);
const unsupported = "도서관 창문 위로 종이비행기가 지나간다.";
const duration = (id, text, targetKeys) => narration(id, text, {targetKeys, ageProgressionConfirmed:true});
const a = [
  kyle("age-k", "나는 20세다."),
  duration("time-k", "카일에게 2년이 흘렀다.", ["multi-kyle"]),
  luna("age-l", "나는 18세다."),
  duration("time-both", "카일과 루나에게 3년이 흘렀다.", ["multi-kyle", "multi-luna"]),
  kyle("job", "내 직업은 기사다."),
  kyle("change", "이제 내 직업은 연금술사다."),
  kyle("guild-first", "나는 길드 소속이다."),
  kyle("guild-second", "나는 길드 소속이다."),
  character("namesake", "루나", "multi-other-luna", "내 직업은 사서다."),
  narration("unparsed", unsupported),
  narration("choice-one", "그로부터 1년이 흘렀다."),
  narration("choice-two", "그로부터 1년이 흘렀다.")
];
const b = [character("new", "별하", "multi-b", "내 직업은 마법사다."), narration("choice-one", "그로부터 1년이 흘렀다.")];
const edited = [a[2], a[0], kyle("job", "이제 내 직업은 약사다."),
  duration("time-both", "카일과 루나에게 3년이 흘렀다.", ["multi-kyle", "multi-luna"]),
  kyle("added", "내 종족은 엘프다."), a[10]];
export const slotId = "multi-reply";
export const choices = ["choice-one", "choice-two"];
export const canary = unsupported;
export function candidate(action, eventVersion, roomId = "synthetic-a") {
  const common = {roomId, slotId, order:101, eventVersion, eventId:"multi-" + action + "-" + eventVersion};
  if (action === "delete") return {...common, type:"delete", confirmed:true};
  const children = action === "b" ? b : action === "edit" ? edited : a;
  return {...common, type:action === "edit" ? "edit" : "select", candidateId:action === "b" ? "B" : "A",
    version:action === "edit" ? 2 : 1, isSelected:true, isComplete:true, isPreview:false, composition:"complete",
    utterances:children.map((part, index) => ({...part, order:index + 1}))};
}

// Installed solely in the temporary Chrome panel through the test runner's CDP session.
// Buttons dispatch the same structured inputs used in the automated suite.
export function manualControls(samples) {
  const box = document.createElement("details");
  box.id = "multi-exercise";
  box.open = true;
  box.style.cssText = "margin:8px;padding:10px;border:1px solid #aaa;border-radius:6px;background:#fff;color:#222;font:14px system-ui";
  const title = document.createElement("summary");
  title.textContent = "합성 후보 연습";
  const help = document.createElement("p");
  help.textContent = "A를 선택해 카일과 루나의 기록을 확인하세요. 도감 아래에서 두 경과의 대상을 각각 선택하거나 취소할 수 있습니다. 개체 상세에서 값을 수동 수정한 뒤 B와 A를 차례로 선택해 보세요. A 수정과 위치 삭제는 마지막에 진행하세요.";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const actions = [["a","후보 A 선택"], ["b","후보 B 선택"], ["edit","A의 발화 수정"], ["delete","답변 위치 삭제"]];
  box.append(title, help);
  const buttons = actions.map(([action, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.fixtureAction = action;
    button.textContent = label;
    button.style.cssText = "margin:2px;padding:5px";
    button.onclick = async () => {
      buttons.forEach(item => { item.disabled = true; });
      try {
        const roomId = fixture.context?.roomId;
        if (!roomId) throw Error("연결된 합성 방이 없습니다.");
        const room = await fixture.read(roomId);
        const event = structuredClone(samples[action]);
        const slot = room.timeline?.slots.find(item => item.slotId === event.slotId);
        if (slot?.deleted) throw Error("이미 삭제한 답변입니다. 다른 합성 방이나 새 연습 창을 사용하세요.");
        if (action === "edit" && (slot?.candidateId !== "A" || slot.version !== 1)) throw Error("후보 A의 첫 버전을 선택한 상태에서 수정하세요.");
        if (action === "delete" && !slot) throw Error("먼저 후보 A를 선택하세요.");
        if (action === "a" && slot?.candidates.find(item => item.candidateId === "A")?.version === 2) {
          Object.assign(event, {version:2, utterances:structuredClone(samples.edit.utterances)});
        }
        event.roomId = roomId;
        event.eventVersion = (slot?.eventVersion ?? 0) + 1;
        event.eventId = crypto.randomUUID();
        const result = await fixture.dispatch(event);
        status.textContent = Array.isArray(result) ? result.map(item => item.text).join(" ") : result.reason;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        buttons.forEach(item => { item.disabled = false; });
      }
    };
    box.append(button);
    return button;
  });
  box.append(status);
  document.body.prepend(box);
}
