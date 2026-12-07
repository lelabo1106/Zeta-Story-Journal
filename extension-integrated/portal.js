// These predicates apply in either document. They inspect only the proposed
// layer, its own direct content and slots. No input value or page text is read.
const generatedLayerPseudos = ["::before", "::after", "::scroll-marker",
  "::scroll-button(block-start)", "::scroll-button(block-end)",
  "::scroll-button(inline-start)", "::scroll-button(inline-end)"]
  .filter(pseudo => CSS.supports("selector(" + pseudo + ")"));

function hasLayerPseudoPaint(element) {
  return generatedLayerPseudos.some(pseudo => {
    const style = getComputedStyle(element, pseudo);
    return style.display !== "none" && !["", "none", "normal"].includes(style.content);
  });
}

function passiveLayerProblems(root) {
  const problems = [];
  const issue = (element, reason) => problems.push({element, reason});
  const input = root instanceof HTMLInputElement;
  if (!input && !(root instanceof HTMLDivElement)) {
    issue(root, "시각 레이어가 내용 없는 배치 상자나 투명한 입력 요소인지 확인할 수 없습니다.");
    return problems;
  }

  for (const animation of root.getAnimations({subtree: true})) {
    if (!animation.pending && animation.playState !== "running") continue;
    const target = animation.effect?.target;
    issue(target instanceof Element && root.contains(target) ? target : root, "레이어 또는 하위 요소의 시각 효과가 전환 중입니다.");
  }

  function inspectBox(element) {
    const css = getComputedStyle(element);
    const role = element.getAttribute("role")?.trim().toLowerCase();
    if (element.closest("[inert]")) issue(element, "레이어 또는 상위 요소에 inert 속성이 있습니다.");
    if ((role && !["none", "presentation", "group", "region", "status", "log"].includes(role)) ||
        (!(element instanceof HTMLInputElement) && element.matches('[tabindex]:not([tabindex="-1"])')) ||
        element.isContentEditable || element.matches(':focus, :fullscreen, [popover], [is], [accesskey], ' +
          '[draggable="true" i], [aria-expanded="true" i], [aria-modal="true" i], [aria-haspopup]:not([aria-haspopup="false" i])')) {
      issue(element, "레이어에 포커스·조작 또는 열린 UI를 나타내는 표식이 있습니다.");
    }
    if (typeof globalThis.chrome?.dom?.openOrClosedShadowRoot !== "function" || chrome.dom.openOrClosedShadowRoot(element)) {
      issue(element, "레이어의 Shadow DOM 안쪽을 빈 구조로 확인할 수 없습니다.");
    }
    if (hasDirectLayoutText(element, css)) issue(element, "레이어에 직접 표시될 수 있는 텍스트가 있습니다.");
    if (!["normal", "none"].includes(css.content) || hasLayerPseudoPaint(element)) {
      issue(element, "레이어에 대체 콘텐츠 또는 가상 요소가 있습니다.");
    }
    if (css.visibility !== "visible") issue(element, "레이어의 표시 상태를 확인할 수 없습니다.");
    if (element === root) {
      if (css.pointerEvents !== "none") issue(element, "레이어가 포인터 입력을 통과시키지 않습니다.");
    } else if (css.pointerEvents !== "none" && (css.pointerEvents !== "auto" ||
        Array.from(element.getClientRects()).some(rect => rect.width > 0 && rect.height > 0))) {
      // Even a fraction of a CSS pixel can receive a pointer.
      issue(element, "레이어의 하위 슬롯이 포인터 입력을 가로챌 수 있습니다.");
    }
    if (element instanceof HTMLInputElement) {
      // Native appearance, borders and the value are composited together at
      // opacity zero. Focus, pointer behavior, generated content, motion and
      // author shadow/child content have separate checks.
      if (css.opacity !== "0") issue(element, "입력 요소의 계산된 불투명도가 0이 아닙니다.");
    } else {
      if (!["block", "flex", "grid", "inline-block", "inline-flex", "inline-grid", "flow-root"].includes(css.display)) {
        issue(element, "레이어의 표시 방식에서 독립적인 가림이 없는지 확인할 수 없습니다.");
      }
      const paint = layoutBoxPaintProblem(css);
      if (paint) issue(element, paint);
    }
  }

  inspectBox(root);
  for (const slot of root.children) {
    if (input || !(slot instanceof HTMLDivElement)) {
      issue(slot, "레이어 안에 빈 DIV 슬롯 이외의 콘텐츠나 조작 요소가 있습니다.");
      continue;
    }
    inspectBox(slot);
    for (const child of slot.children) {
      issue(child, "슬롯에 새로운 자손 콘텐츠가 있어 빈 구조를 확인할 수 없습니다.");
    }
  }
  return problems;
}

// A named portal on the host also needs its original iframe/owner and direct
// hit proof. A matching ID alone never establishes either emptiness or identity.
function hostPortalProblems(root, frame, hit) {
  const problems = [];
  if (window !== window.top || location.origin !== "https://zeta-ai.io" ||
      !(frame instanceof HTMLIFrameElement) || !(root instanceof HTMLDivElement) ||
      !root.matches("div#portal-container") || root.contains(frame) ||
      document.querySelectorAll('[id="portal-container"]').length !== 1) {
    problems.push({element: root, reason: "대화 iframe과 분리된 고유 포털을 확인할 수 없습니다."});
  }
  if (getComputedStyle(root).position !== "fixed") {
    problems.push({element: root, reason: "메인 포털의 고정 배치를 확인할 수 없습니다."});
  }
  if (hit !== frame) {
    problems.push({element: root, reason: "포털과 겹치는 지점에서 대화 iframe을 직접 확인할 수 없습니다."});
  }
  return problems;
}
