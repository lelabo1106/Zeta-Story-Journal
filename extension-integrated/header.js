// Header controls are not message sources. Their exposure is diagnostic only.
function observeHeaderButtons(rows) {
  for (const [name, selector] of [
    ["뒤로 가기", 'button[aria-label="Go back"]'],
    ["프로필", 'button[data-testid="chat-header-profile"]'],
    ["모델 선택", 'button[data-testid="chat-header-model"]'],
    ["대화 메뉴", 'button[aria-label="Open chat menu"]']
  ]) {
    const buttons = document.querySelectorAll(selector);
    const button = buttons.length === 1 ? buttons[0] : null;
    const rect = visibleScreenRect(button);
    const fullyVisible = rect && screenRectContains(rect, button.getBoundingClientRect()) && hitsSurface(button, rect, true);
    screenEvidence(rows, "C", "상단 헤더", "UI-button-hit · " + name,
      !button ? "unevaluated" : fullyVisible ? "pass" : "fail",
      !button ? "고유한 버튼을 확인할 수 없습니다." :
      fullyVisible ? "버튼 표본이 노출됩니다." : "버튼 경계 또는 표본 일부가 노출되지 않습니다.");
  }
}
