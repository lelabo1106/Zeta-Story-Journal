// Application-specific selectors below come from the user's live DOM observations.
const CHAT_LOG_SELECTOR = '[role="log"][aria-label="Chat messages"]';
const blockingScreens = [
  ["saved_preview", '[data-testid="saved-room-messages"]', "저장된 대화 미리보기 영역을 감지했습니다."],
  ["saved_list", '[data-testid="saved-room-list-scroll"]', "저장된 대화 목록을 감지했습니다."],
  ["editing", 'button[aria-label="Cancel editing"], button[aria-label="Save edit"]', "답변 수정 버튼을 감지했습니다."],
  ["deleting", '[data-testid="delete-mode-header-clear"]', "삭제 대상 선택 화면을 감지했습니다."],
  ["profile_selection", '[data-key="player-character-select"]', "프로필 선택 영역을 감지했습니다."]
];

function unknownScreen(reason) { return { state: "unknown", reason }; }

function viewportUsesBodyOverflow(body, css) {
  const root = document.documentElement;
  if (body !== document.body || body.parentElement !== root || !(root instanceof HTMLHtmlElement)) return false;
  const rootCSS = getComputedStyle(root);
  return rootCSS.overflowX === "visible" && rootCSS.overflowY === "visible" &&
    [css, rootCSS].every(style => style.contain === "none" && style.containerType === "normal" &&
      style.contentVisibility === "visible" && style.display !== "none");
}

function clipScreenRect(r, firstClippingElement) {
  const root = document.documentElement;
  let left = Math.max(0, r.left), right = Math.min(root.clientWidth, r.right);
  let top = Math.max(0, r.top), bottom = Math.min(root.clientHeight, r.bottom);
  for (let p = firstClippingElement; p && p !== root; p = p.parentElement) {
    const css = getComputedStyle(p);
    if (css.overflowX === "visible" && css.overflowY === "visible") continue;
    // When body overflow propagates to the viewport, its own box does not
    // clip absolute children. The viewport has already been intersected above.
    if (p === document.body && viewportUsesBodyOverflow(p, css)) continue;
    const clip = p.getBoundingClientRect();
    if (css.overflowX !== "visible") {
      left = Math.max(left, clip.left + p.clientLeft);
      right = Math.min(right, clip.left + p.clientLeft + p.clientWidth);
    }
    if (css.overflowY !== "visible") {
      top = Math.max(top, clip.top + p.clientTop);
      bottom = Math.min(bottom, clip.top + p.clientTop + p.clientHeight);
    }
  }
  return right > left && bottom > top ? { left, right, top, bottom } : null;
}

function visibleScreenRect(element, includeInactive = false, checkOpacity = true) {
  if (!element || !element.checkVisibility({ checkOpacity, checkVisibilityCSS: true }) ||
      (!includeInactive && element.closest('[hidden], [inert], [aria-hidden="true" i]'))) return null;
  return clipScreenRect(element.getBoundingClientRect(), element.parentElement);
}

function screenRectContains(outer, inner) {
  return inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
}

function screenIntersection(a, b) {
  const part = {left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom)};
  return part.left < part.right && part.top < part.bottom ? part : null;
}

function hasDirectLayoutText(element, css) {
  return document.evaluate("boolean(text()[normalize-space()])", element, null,
    XPathResult.BOOLEAN_TYPE, null).booleanValue ||
    (css.whiteSpaceCollapse !== "collapse" && Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE));
}

function layoutBoxPaintProblem(css) {
  if (css.backgroundColor !== "transparent" && !/^rgba\([\d.]+, [\d.]+, [\d.]+, 0\)$/.test(css.backgroundColor)) {
    return "배경의 완전한 투명성을 확인할 수 없습니다.";
  }
  if (![css.backgroundImage, css.boxShadow, css.borderImageSource, css.textShadow, css.filter,
      css.backdropFilter, css.appearance, css.resize].every(value => value === "none") ||
      css.mixBlendMode !== "normal" || css.textDecorationLine !== "none") {
    return "배경 이미지, 그림자, 필터 또는 다른 시각 효과가 있습니다.";
  }
  if ([css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth]
      .some(width => width !== "0px") || (css.outlineStyle !== "none" && css.outlineWidth !== "0px") ||
      (css.columnRuleStyle !== "none" && css.columnRuleWidth !== "0px")) {
    return "테두리, 윤곽선 또는 구분선이 있습니다.";
  }
  if (![css.overflowX, css.overflowY].every(value => ["visible", "hidden", "clip"].includes(value))) {
    return "스크롤바가 표시될 가능성이 있습니다.";
  }
  return null;
}

function activeScreenMotion(elements) {
  return document.getAnimations().some(animation => {
    if (!animation.pending && animation.playState !== "running") return false;
    const target = animation.effect?.target;
    return target instanceof Element && elements.some(element => target.contains(element));
  });
}

// Diagnostics contain only fixed document, target and rule labels.
function surfaceHold(target, rule) {
  const scope = window === top ? "메인 페이지" : "대화 프레임";
  return unknownScreen(`${scope} · ${target} · ${rule}`);
}

function blockingScreen(target, rows) {
  // Even a retained background marker prevents a positive ready decision.
  const matches = blockingScreens.filter(([, selector]) => document.querySelector(selector));
  const previewWithList = matches.length === 2 && matches[0][0] === "saved_preview" && matches[1][0] === "saved_list";
  const conflict = matches.length > 1 && !previewWithList;
  for (const [state, , reason] of matches) screenEvidence(rows, "B", target, state, "fail", reason);
  if (!matches.length) screenEvidence(rows, "B", target, "위험 화면 표식", "pass", "알려진 차단 화면 표식이 없습니다.");
  const primary = conflict ? unknownScreen("서로 다른 차단 화면 표식이 함께 있습니다.") :
    matches.length ? {state: matches[0][0], reason: matches[0][2]} : null;
  if (conflict) screenEvidence(rows, "B", target, "표식 충돌", "fail", primary.reason);
  if (primary && !rows) return primary;
  // Native/ARIA semantics signal an overlay without assuming a private Zeta class.
  // A rendered modal or close-menu control can sit outside a clipped viewport
  // while the background composer still accepts hit tests. It still vetoes ready.
  let overlay = null;
  for (const [condition, selector] of [
    ["대화상자", 'dialog[open], [aria-modal="true" i], [role="dialog"], [role="alertdialog"]'],
    ["열린 메뉴", '[role="menu"], :popover-open, button[aria-label="Close chat menu"], [aria-expanded="true" i]:is([aria-haspopup]:not([aria-haspopup="false" i]), [data-testid="chat-header-profile"], [data-testid="chat-header-model"], button[aria-label="Open chat menu"])']
  ]) {
    const found = Array.from(document.querySelectorAll(selector)).some(element =>
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !element.closest("[hidden]"));
    if (found) overlay = surfaceHold(target, "열린 메뉴 또는 대화상자를 감지했습니다.");
    screenEvidence(rows, "B", target, condition, found ? "fail" : "pass",
      found ? "표시된 위험 화면 표식이 있습니다." : "표시된 표식이 없습니다.");
  }
  return primary || overlay;
}

// Item ownership determines what can be read. Sample only the active reading
// surface and the composer, never individual messages or header decorations.
function hitsSurface(element, rect, requireEvery) {
  const fractions = [1/6, 1/2, 5/6];
  const hit = (x, y) => element.contains(document.elementFromPoint(
    rect.left + (rect.right - rect.left) * x, rect.top + (rect.bottom - rect.top) * y));
  return requireEvery ? fractions.every(y => fractions.every(x => hit(x, y))) :
    fractions.some(y => fractions.some(x => hit(x, y)));
}

function overlapFraction(part, rect) {
  return ((part.right - part.left) * (part.bottom - part.top)) /
    ((rect.right - rect.left) * (rect.bottom - rect.top));
}

function commonScreenAncestor(node, other) {
  while (node && !node.contains(other)) node = node.parentElement;
  return node;
}

// elementsFromPoint omits pointer-transparent paint. A hit from a *different*
// box is a witness only if that box and the disputed paint belong to the
// same atomic 2-D stacking context, disjoint from the input or Send button.
function paintGroupReason(node, css) {
  if (!(node instanceof HTMLElement) || ["none", "contents"].includes(css.display)) return "";
  if (["fixed", "sticky"].includes(css.position)) return "고정 배치";
  if (css.zIndex !== "auto") {
    if (["absolute", "relative"].includes(css.position)) return "배치와 z-index";
    if (node.parentElement && /^(inline-)?(flex|grid)$/.test(getComputedStyle(node.parentElement).display)) return "flex/grid 항목과 z-index";
  }
  if (css.isolation === "isolate") return "isolation";
  if (Number(css.opacity) < 1) return "opacity";
  if (css.filter !== "none" || css.backdropFilter !== "none") return "필터";
  if (css.mixBlendMode !== "normal") return "혼합 모드";
  if (/\b(layout|paint|strict|content)\b/.test(css.contain) && css.display !== "inline") return "contain";
  if (!["inline", "table-column", "table-column-group"].includes(css.display) &&
      [css.transform, css.translate, css.rotate, css.scale].some(value => value !== "none")) return "변환";
  return "";
}

function behindComposer(layer, control, log, items, owner, part, issues, diagnostic) {
  const common = commonScreenAncestor(layer, control);
  const x = (part.left + part.right) / 2, y = (part.top + part.bottom) / 2;
  const stack = document.elementsFromPoint(x, y);
  const index = stack.indexOf(control);
  // A high-z icon inside a button need not share its button's own paint
  // level. Compare against the control itself, not just one of its children.
  function evidence(pass, reason, group, witness) {
    if (!diagnostic) return {pass};
    return {pass, detail: paintOrderEvidence({reason, group, witness, control, layer, common, log, stack, owner})};
  }
  if (!owner || owner.closest('[hidden], [inert], [aria-hidden="true" i]') ||
      !screenRectContains(owner.getBoundingClientRect(), layer.getBoundingClientRect()) ||
      issues.some(issue => chatSlotFor(log, issue.element, items) !== owner)) {
    return evidence(false, "겹침 요소와 실패 노드를 같은 대화 목록 행에 한정할 수 없습니다.");
  }
  if (index < 0 || !control.contains(stack[0])) return evidence(false, "교차 중심의 맨 앞에서 입력 컨트롤 본체를 확인할 수 없습니다.");
  if (document.querySelector(':modal, :popover-open, :fullscreen') ||
      [layer, ...layer.querySelectorAll("*")].some(node => node instanceof HTMLElement && opaqueMessageHost(node))) {
    return evidence(false, "최상위 레이어가 열려 있거나 확인할 수 없는 Shadow DOM이 있습니다.");
  }
  for (const start of [control, layer]) {
    for (let p = start; p; p = p.parentElement) {
      const css = getComputedStyle(p);
      if (css.transformStyle === "preserve-3d" || css.perspective !== "none") return evidence(false, "3D 배치의 페인트 순서를 확정할 수 없습니다.");
    }
  }
  let nearest = null;
  for (let p = layer; p && p !== common; p = p.parentElement) {
    const rule = paintGroupReason(p, getComputedStyle(p));
    if (!rule) continue;
    nearest ??= p;
    const representative = stack.findIndex(hit => p.contains(hit));
    if (representative < 0) continue;
    const behind = representative > index;
    return evidence(behind, behind ? "동일 페인트 그룹이 입력 컨트롤 본체 뒤에 있습니다." :
      "동일 페인트 그룹이 입력 컨트롤 본체보다 앞에 있습니다.", p, stack[representative]);
  }
  return evidence(false, "공통 조상 아래에서 뒤쪽 페인트 순서를 입증하는 그룹과 히트 대표를 찾지 못했습니다.", nearest);
}

function surfaceRow(log, layer, items, relation) {
  if (relation.slot) return relation.slot;
  if (!relation.owner) return null;
  // A proven singleton does not need a list. A logical text owner inside a
  // rejected or escaping branch is not a substitute for its physical slot.
  for (let p = layer; p !== log; p = p.parentElement) {
    const reason = items.decisions.get(p);
    if (items.slots.has(p) || reason === ROW_CONFLICT || reason === DETACHED) return null;
  }
  return relation.owner;
}

function inspectSurfaces(elements, labels, log, items, rows) {
  let first = null;
  function fail(target, condition, reason, node) {
    first ??= surfaceHold(target, reason);
    screenEvidence(rows, "B", target, condition, "fail", reason, node);
  }
  const surfaces = [];
  for (const [index, element] of elements.entries()) {
    const target = labels[index];
    const rect = visibleScreenRect(element);
    if (!rect) {
      if (element) fail(target, "활성 표시 영역", "활성 대화 표면의 표시 범위를 확인할 수 없습니다.");
      screenEvidence(rows, "B", target, "노출 표본", "unevaluated", "표본을 검사할 활성 영역이 없습니다.");
      continue;
    }
    if (!hitsSurface(element, rect, element !== log)) {
      fail(target, "노출 표본", "대상에서 노출된 표본을 확인할 수 없습니다.");
    } else {
      screenEvidence(rows, "B", target, "노출 표본", "pass", "현재 대화 표면의 노출을 확인했습니다.");
    }
    surfaces.push({element, rect, target});
  }
  if (!surfaces.length || (first && !rows)) return first || unknownScreen("활성 대화 표면이 없습니다.");

  const hostFrame = surfaces.find(({element}) => element instanceof HTMLIFrameElement)?.element;
  const proof = new Map();
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
  for (let layer = walker.nextNode(); layer; layer = walker.nextNode()) {
    if (elements.includes(layer)) continue;
    const css = getComputedStyle(layer);
    const hostPortal = hostFrame && layer.matches("#portal-container");
    // Grid items and negative margins can superimpose peer branches without
    // positioned CSS. A rejected list slot still needs the same overlay test.
    const rejectedSlot = items?.decisions.has(layer) && !items.roots.has(layer) && !items.slots.has(layer) && !items.lists.has(layer);
    if (!hostPortal && !rejectedSlot && !["absolute", "fixed", "sticky"].includes(css.position) &&
        css.transform === "none" && css.zIndex === "auto" && !layer.inert) continue;
    const bounds = visibleScreenRect(layer, true, false);
    if (!bounds) continue;
    for (const {element, rect, target} of surfaces) {
      if (layer.contains(element)) continue;
      const part = screenIntersection(rect, bounds);
      if (!part) continue;
      const fraction = overlapFraction(part, rect);
      let relation = null;
      let ownership = "대상 외부";
      if (element === log) {
        // A small overlap alone says nothing about which reply is selected.
        if (fraction < 0.5) continue;
        if (log.contains(layer)) {
          relation = chatItemRelation(log, layer, items);
          const owner = surfaceRow(log, layer, items, relation);
          const attached = css.position !== "fixed" || (owner && owner.contains(layer.offsetParent));
          // Use the full mounted box, not its viewport-clipped sliver. A
          // detached layer cannot gain row ownership simply by scrolling.
          const inItem = relation.slot ? chatSlotContains(relation.slot, layer, items) :
            owner && screenRectContains(owner.getBoundingClientRect(), layer.getBoundingClientRect());
          if (!rejectedSlot && attached && inItem) continue;
          if (items.lists.has(layer) && !["fixed", "sticky"].includes(css.position)) continue;
          ownership = owner ? "항목 경계 또는 배치 기준을 벗어남" : "log 내부, 항목 소속 미확인";
        }
      } else if (element.contains(layer)) continue;
      let formatter, order;
      const describe = (reason, culprit) => {
        if (!rows) return reason;
        formatter ??= surfaceFailureFormatter({ownership, fraction, relation, layer, log, items, element, rect, part, surfaces, order});
        return formatter(reason, culprit);
      };
      const hit = document.elementFromPoint((part.left + part.right) / 2, (part.top + part.bottom) / 2);
      if (hostPortal || css.pointerEvents === "none") {
        if (!proof.has(layer)) proof.set(layer, passiveLayerProblems(layer));
        const issues = hostPortal ? [...hostPortalProblems(layer, element, hit), ...proof.get(layer)] : proof.get(layer);
        if (issues.length && (element instanceof HTMLTextAreaElement || element instanceof HTMLButtonElement) &&
            css.pointerEvents === "none" && (rows || (log?.contains(layer) && !rejectedSlot))) {
          const owner = log && !rejectedSlot ? chatSlotFor(log, layer, items) : null;
          order = behindComposer(layer, element, log, items, owner, part, issues, Boolean(rows));
          if (order.pass) {
            screenEvidence(rows, "B", target, "대화 행 페인트 순서", "pass", order.detail);
            continue;
          }
        }
        for (const issue of issues) fail(target, hostPortal ? "포털 가림" : "시각 레이어", describe(issue.reason, issue.element), issue.element);
      } else if (layer.closest("[inert]") || !hit || layer.contains(hit)) {
        fail(target, "독립 레이어", describe("대화 표면에 별도의 레이어가 겹쳐 활성 영역을 확인할 수 없습니다.", layer), layer);
      }
      if (first && !rows) return first;
    }
  }
  return first || {state: "ready", reason: ""};
}

function inspectHostScreen(frame, rows) {
  const blocked = blockingScreen("iframe", rows);
  if (blocked && !rows) return blocked;
  if (!frame) {
    screenEvidence(rows, "A", "iframe", "프레임 노출", "unevaluated", "검증된 직속 후보가 없습니다.");
    return blocked || unknownScreen("메인 화면에서 검사할 대화 프레임을 확인할 수 없습니다.");
  }
  const moving = activeScreenMotion([frame]);
  const motion = moving && {state: "transitioning", reason: "대화 프레임의 화면이 전환 중입니다."};
  screenEvidence(rows, "B", "iframe", "화면 전환", moving ? "fail" : "pass",
    moving ? motion.reason : "프레임이나 상위 요소에 진행 중인 전환이 없습니다.");
  if (motion && !rows) return motion;
  const exposure = inspectSurfaces([frame], ["iframe"], null, null, rows);
  return blocked || motion || exposure;
}

function inspectChatScreen(view, rows) {
  const blocked = blockingScreen("log·입력창·Send 버튼", rows);
  if (blocked && !rows) return blocked;
  const labels = ["log", "입력창", "Send 버튼"];
  const elements = [CHAT_LOG_SELECTOR, 'textarea[aria-label="내용 입력하기"]', 'button[data-testid="chat-send-button"]']
    .map((selector, i) => {
      const matches = Array.from(document.querySelectorAll(selector)).filter(element =>
        !element.closest('[hidden], [inert], [aria-hidden="true" i]') &&
        element.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) &&
        (i === 0 || !element.closest('[role="log"]')));
      const valid = matches.length === 1 && (i !== 2 || matches[0].getAttribute("aria-label") === "Send");
      screenEvidence(rows, "A", labels[i], "정상 대화 요소 식별", valid ? "pass" : "fail",
        valid ? "현재 활성 구조에 속한 요소가 유일합니다." : "요소가 없거나 중복되거나 식별 표식이 다릅니다.");
      return valid ? matches[0] : null;
    });
  const [log, input, send] = elements;
  view.log = log;
  let first = blocked;
  if (!log || !input || !send) first ??= unknownScreen("대화 영역, 일반 입력창, 전송 버튼을 각각 하나씩 확인할 수 없습니다.");
  if (first && !rows) return first;
  const disabled = send?.matches(':disabled, [aria-disabled="true" i]');
  screenEvidence(rows, "B", "Send 버튼", "전송 가능 상태", !send ? "unevaluated" : disabled ? "fail" : "pass",
    !send ? "유일한 Send 버튼을 확인할 수 없습니다." : disabled ? "전송 버튼이 비활성 상태입니다." : "활성 상태입니다. 생성 성공 여부는 미확인입니다.");
  if (disabled) first ??= {state: "generating", reason: "전송 버튼이 비활성 상태입니다. 생성 성공 여부는 확인할 수 없습니다."};
  const locked = input && (input.matches(':disabled, [aria-disabled="true" i]') || input.readOnly);
  screenEvidence(rows, "B", "입력창", "일반 입력 가능 상태", !input ? "unevaluated" : locked ? "fail" : "pass",
    !input ? "유일한 입력창을 확인할 수 없습니다." : locked ? "일반 입력창에 입력할 수 없는 상태입니다." : "일반 입력창이 사용 가능합니다.");
  if (locked) first ??= unknownScreen("일반 입력창에 입력할 수 없는 상태입니다.");
  if (first && !rows) return first;
  const controls = [input, send].filter(Boolean);
  const moving = controls.length && activeScreenMotion(controls);
  if (moving) first ??= {state: "transitioning", reason: "대화 입력 영역이 전환 중입니다."};
  screenEvidence(rows, "B", "입력창·Send 버튼", "화면 전환", !controls.length ? "unevaluated" : moving ? "fail" : "pass",
    !controls.length ? "입력 컨트롤을 확인할 수 없습니다." : moving ? "대화 입력 영역이 전환 중입니다." : "확인한 입력 영역에 진행 중인 전환이 없습니다.");
  if (first && !rows) return first;
  if (rows) observeHeaderButtons(rows);
  view.items = log ? buildChatItems(log, Boolean(rows)) : null;
  const exposure = inspectSurfaces(elements, labels, log, view.items, rows);
  return first || exposure;
}
