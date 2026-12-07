// A report numbers its own nodes. DOM references stay in this document and are
// released with the report. Never serialize arbitrary tag names, CSS strings,
// form values, labels, element IDs, or the contents of generated layers.
const layerDetailsByReport = new WeakMap();
const publicLayerTags = new Set(("a abbr address area article aside audio b base bdi bdo blockquote body br button canvas " +
  "caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure " +
  "footer form h1 h2 h3 h4 h5 h6 header hgroup hr html i iframe img input ins kbd label legend li link main map mark " +
  "menu meta meter nav noscript object ol optgroup option output p picture pre progress q rp rt ruby s samp script " +
  "search section select selectedcontent slot small source span strong style sub summary sup table tbody td template " +
  "textarea tfoot th thead time title tr track u ul var video wbr svg g path rect circle ellipse line polygon polyline " +
  "text image use math").split(" "));
const publicPointerModes = new Set(("auto none all visible visiblePainted visibleFill visibleStroke " +
  "painted fill stroke bounding-box").split(" "));

function publicLayerTag(element) {
  if (!element) return "없음";
  return publicLayerTags.has(element.localName) ? element.localName.toUpperCase() : "기타";
}

function layerEvidence(rows, node) {
  let details = layerDetailsByReport.get(rows);
  if (!details) {
    details = new Map();
    layerDetailsByReport.set(rows, details);
  }
  if (details.has(node)) return details.get(node);
  const css = getComputedStyle(node);
  const rect = node.getBoundingClientRect();
  const portal = node.closest('[id="portal-container"]');
  const tag = publicLayerTag(node);
  const position = ["static", "relative", "absolute", "fixed", "sticky"].includes(css.position) ? css.position : "미확인";
  const pointer = publicPointerModes.has(css.pointerEvents) ? css.pointerEvents : "미확인";
  const opacity = Number(css.opacity);
  const number = n => Number.isFinite(n) ? String(n) : "미확인";
  const effects = [
    ["배경 이미지", css.backgroundImage], ["그림자", css.boxShadow], ["글자 그림자", css.textShadow],
    ["테두리 이미지", css.borderImageSource], ["필터", css.filter], ["배경 필터", css.backdropFilter]
  ].filter(([, value]) => value !== "none").map(([label]) => label);
  if (hasLayerPseudoPaint(node)) effects.push("가상 요소");
  const paintRule = layoutBoxPaintProblem(css);
  if (!effects.length && paintRule) effects.push(paintRule);
  const text = [
    `레이어 #${details.size + 1}`, `태그 ${tag}`, `포털 ${portal === node ? "본체" : portal ? "내부" : "아님"}`,
    `position ${position}`, `x ${number(rect.x)}, y ${number(rect.y)}, w ${number(rect.width)}, h ${number(rect.height)} (CSS px)`,
    `pointer-events ${pointer}`, `opacity ${number(opacity)}`,
    effects.length ? `시각 효과 있음(${effects.join(" · ")})` : "시각 효과 없음",
    `직접 자식 ${node.childElementCount}, 전체 자손 ${node.querySelectorAll("*").length}`
  ].join(" · ");
  details.set(node, text);
  return text;
}

// Runtime and diagnostic paths use the same predicates. Only the latter
// measures a failing element and evaluates past an early hold.
function screenEvidence(rows, category, target, condition, status, evidence, culprit) {
  if (!rows) return;
  if (status === "fail" && culprit instanceof Element) evidence += "\n" + layerEvidence(rows, culprit);
  if (rows.some(row => row.target === target && row.condition === condition &&
      row.status === status && row.evidence === evidence)) return;
  rows.push({category, target, condition, status, blocking: category !== "C" && status === "fail", evidence});
}

function childTagSummary(element) {
  const tags = new Map();
  for (const child of element.children) {
    const tag = publicLayerTag(child);
    tags.set(tag, (tags.get(tag) || 0) + 1);
  }
  return Array.from(tags, ([tag, count]) => tag + " " + count + "개").join(", ") || "없음";
}

// Only run for a reported failure. Describe the actual overlapping branch
// using HTML tag categories, counts and structural decisions from this probe.
function logLayerEvidence(layer, log, items, relation) {
  const parents = [];
  for (let p = layer.parentElement; p && p !== log; p = p.parentElement) {
    parents.push(publicLayerTag(p));
  }
  const ancestry = [...parents.slice(0, 6), ...(parents.length > 6 ? ["…"] : []), "log"];
  let branch = layer;
  const list = relation.list;
  if (list && list !== layer) {
    while (branch.parentElement && branch.parentElement !== list) branch = branch.parentElement;
  }
  const siblings = new Set();
  if (list && list !== layer) {
    for (const root of items.slots) {
      if (root === list || !list.contains(root)) continue;
      let entry = root;
      while (entry.parentElement !== list) entry = entry.parentElement;
      if (entry !== branch) siblings.add(entry);
    }
  }
  const present = selector => (layer.matches(selector) || layer.querySelector(selector)) ? "있음" : "없음";
  return [
    "검사한 겹침 요소 " + publicLayerTag(layer),
    "부모 경로(가까운 순) " + ancestry.join(" → "),
    "직접 자식 유형 " + childTagSummary(layer),
    "목록 컨테이너 " + publicLayerTag(list),
    "등록 항목 형제 " + (list && list !== layer ? siblings.size + "개" : "미평가"),
    "이미지 요소 " + present("img, picture, svg image"),
    "조작 요소 " + present('button, a[href], input, select, textarea, [role="button"], [role="link"]'),
    "본문 표식 " + present("div.chat"),
    "항목 판정 " + relation.reason
  ].join(" · ");
}

function screenBoxText(box) {
  return box ? `x ${box.left}, y ${box.top}, w ${box.right - box.left}, h ${box.bottom - box.top} (CSS px)` : "확인 불가";
}

// CSS content box only. Never inspect the textarea's value, selection or glyphs.
// Subtracting CSS-pixel padding from transformed client coordinates is valid
// for translations. A different coordinate system or scrolled text is unknown.
function inputTextBox(input) {
  if (!(input instanceof HTMLTextAreaElement) || input.scrollLeft || input.scrollTop ||
      input.scrollHeight > input.clientHeight || input.scrollWidth > input.clientWidth) return null;
  const css = getComputedStyle(input);
  if (css.textIndent !== "0px" || css.textShadow !== "none" || input.getClientRects().length !== 1) return null;
  for (let p = input; p; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (style.zoom !== "1" || style.scale !== "none" || style.rotate !== "none" || style.perspective !== "none") return null;
    if (style.transform !== "none") {
      const m = new DOMMatrixReadOnly(style.transform);
      if (!m.is2D || m.a !== 1 || m.b !== 0 || m.c !== 0 || m.d !== 1) return null;
    }
  }
  const box = input.getBoundingClientRect();
  const text = {
    left: box.left + parseFloat(css.borderLeftWidth) + parseFloat(css.paddingLeft),
    right: box.right - parseFloat(css.borderRightWidth) - parseFloat(css.paddingRight),
    top: box.top + parseFloat(css.borderTopWidth) + parseFloat(css.paddingTop),
    bottom: box.bottom - parseFloat(css.borderBottomWidth) - parseFloat(css.paddingBottom)
  };
  return text.right > text.left && text.bottom > text.top ? text : null;
}

function paintTag(node) {
  const css = getComputedStyle(node);
  const position = ["static", "relative", "absolute", "fixed", "sticky"].includes(css.position) ? css.position : "미확인";
  const level = css.zIndex === "auto" || /^-?\d+$/.test(css.zIndex) ? css.zIndex : "미확인";
  return publicLayerTag(node) + "(position " + position + ", z-index " + level + ")";
}

function paintOrderEvidence({reason, group, witness, control, layer, common, log, stack, owner}) {
  const path = [];
  const describe = node => {
    const membership = [node === control ? "검사 대상" : control.contains(node) ? "대상 자손" : "",
      node === layer ? "겹침 요소" : layer.contains(node) ? "겹침 요소 자손" : "", node === common ? "공통 조상" : "",
      group?.contains(node) ? "그룹 내부" : "", log?.contains(node) ? "log 내부" : ""].filter(Boolean).join(", ");
    return paintTag(node) + (membership ? "[" + membership + "]" : "");
  };
  const trace = stack.slice(0, 12).map(describe).join(" → ") + (stack.length > 12 ? " → …" : "");
  for (let p = layer; p; p = p.parentElement) {
    const rule = paintGroupReason(p, getComputedStyle(p));
    path.push(paintTag(p) + (rule ? "[" + rule + "]" : ""));
    if (p === common) break;
  }
  return [reason, "행 소속 " + publicLayerTag(owner), "공통 조상 " + publicLayerTag(common),
    "레이어부터 공통 조상까지 " + path.join(" → "), "교차 중심 포인터 스택 " + (trace || "없음"),
    "페인트 그룹 " + (group ? paintTag(group) : "미확인"), "그룹의 히트 대표 " + (witness ? paintTag(witness) : "미확인")].join(" · ");
}

// A passive subtree proof can fail on a descendant which does not itself
// cover the composer. Describe both nodes and their own clipped intersections.
// No DOM is changed to reveal an underlying hit target.
function composerNodeEvidence(label, node, control, rect, part, controls, log, items) {
  const common = commonScreenAncestor(node, control);
  function branchPath(start) {
    const path = [];
    for (let p = start; p && p !== common; p = p.parentElement) path.push(publicLayerTag(p));
    return [...path.slice(0, 6), ...(path.length > 6 ? ["…"] : []), publicLayerTag(common)].join(" → ");
  }
  const form = control.closest("form");
  const box = node.getBoundingClientRect();
  const css = getComputedStyle(node);
  const position = ["static", "relative", "absolute", "fixed", "sticky"].includes(css.position) ? css.position : "미확인";
  const facts = [
    label + " " + publicLayerTag(node),
    `x ${box.x}, y ${box.y}, w ${box.width}, h ${box.height} (CSS px)`,
    "position " + position, "pointer-events " + (publicPointerModes.has(css.pointerEvents) ? css.pointerEvents : "미확인"),
    "부모 " + publicLayerTag(node.parentElement), "직접 자식 유형 " + childTagSummary(node),
    "가장 가까운 공통 조상 " + publicLayerTag(common),
    "공통 조상의 활성 log 포함 " + (!log ? "미평가" : common?.contains(log) ? "예" : "아니오"),
    "레이어의 활성 log 소속 " + (!log ? "미평가" : log.contains(node) ? chatItemRelation(log, node, items).reason : "log 밖"),
    `뷰포트 w ${document.documentElement.clientWidth}, h ${document.documentElement.clientHeight} (CSS px)`,
    "검사 대상 원래 경계 " + screenBoxText(control.getBoundingClientRect()),
    "클리핑 후 레이어 " + screenBoxText(visibleScreenRect(node, true, false)),
    "클리핑 후 검사 대상 " + screenBoxText(rect),
    "요소 경로 " + branchPath(node), "검사 대상 경로 " + branchPath(control),
    "공통 조상 안의 입력 컨트롤 " + (controls.filter(s => common?.contains(s.element)).map(s => s.target).join(", ") || "없음"),
    "같은 form 조상 " + (!form ? "대상에 form 조상 없음" : form === node.closest("form") ? "예" : "아니오"),
    "요소의 모달·메뉴 조상 표식 " + (node.closest('dialog[open], [aria-modal="true" i], [role="dialog"], [role="alertdialog"], [role="menu"], :popover-open') ? "있음" : "없음")
  ];
  if (control instanceof HTMLTextAreaElement) {
    const text = inputTextBox(control);
    facts.push("입력창 CSS 텍스트 영역 " + screenBoxText(text),
      "교차 영역과 CSS 텍스트 영역의 겹침 " + (!text ? "미평가" : part && screenIntersection(part, text) ? "있음" : "없음"));
  }
  if (part) {
    const width = part.right - part.left, height = part.bottom - part.top;
    const x = (part.left + part.right) / 2, y = (part.top + part.bottom) / 2;
    const stack = document.elementsFromPoint(x, y);
    const index = stack.findIndex(hit => control.contains(hit));
    const next = stack.find(hit => !node.contains(hit));
    facts.push(
      `교차 영역 x ${part.left}, y ${part.top}, w ${width}, h ${height} · ${width * height} CSS px² (대상 대비 ${Number((100 * overlapFraction(part, rect)).toFixed(2))}%)`,
      `교차 중심 (${x}, ${y}) 포인터 최상단 ${publicLayerTag(stack[0])}`,
      "포인터 스택의 검사 대상 " + (index < 0 ? "없음" : (index + 1) + "번째"),
      "요소 바깥의 첫 포인터 대상 " + publicLayerTag(next) + (next && control.contains(next) ? " (검사 대상 또는 자손)" : "")
    );
  } else facts.push("검사 대상과의 교차 영역 없음 · 0 CSS px² · 교차 중심 히트 미평가");
  return facts.join(" · ");
}

// Diagnostic-only comparison of mounted rows. This never opens an image or
// asks for a text/attribute value. A physical row can hold several messages.
function observeNontextOverlap(log, model, candidateBodies, rows) {
  const surface = visibleScreenRect(log);
  if (!surface) return;
  const textSlots = new Set();
  // A row containing unassigned prose is unresolved, not a non-text row.
  for (const body of candidateBodies) {
    for (let p = body; p && p !== log; p = p.parentElement) if (model.slots.has(p)) textSlots.add(p);
  }
  let winner, largest = 0;
  for (const slot of model.slots) {
    if (textSlots.has(slot)) continue;
    const visible = visibleScreenRect(slot);
    const part = visible && screenIntersection(visible, surface);
    const fraction = part ? overlapFraction(part, surface) : 0;
    if (fraction > largest) {
      winner = slot;
      largest = fraction;
    }
  }
  const facts = winner ? [
    "등록된 비텍스트 행 " + publicLayerTag(winner), "원래 경계 " + screenBoxText(winner.getBoundingClientRect()),
    "직접 자식 " + winner.childElementCount + "개", "직접 자식 유형 " + childTagSummary(winner),
    "전체 자손 " + winner.querySelectorAll("*").length + "개",
    "이미지 요소 " + (winner.matches("img, picture") || winner.querySelector("img, picture, svg image") ? "있음" : "없음"),
    "조작 요소 " + (winner.matches("button, a[href], input, [role=button]") ||
      winner.querySelector("button, a[href], input, [role=button]") ? "있음" : "없음"),
    "현재 log와 겹친 면적 " + Number((largest * 100).toFixed(2)) + "%",
    chatItemRelation(log, winner, model).reason
  ].join(" · ") : "지원 텍스트 후보가 없는 등록 행 중 현재 log의 표시 범위와 겹치는 행이 없습니다.";
  screenEvidence(rows, "C", "log", "가장 넓게 겹치는 비텍스트 행", "pass", facts);
}

function surfaceFailureFormatter({ownership, fraction, relation, layer, log, items, element, rect, part, surfaces, order}) {
  let rootContext;
  return (reason, culprit) => {
    const detail = reason + " " + ownership + " · 대상과 겹친 면적 " + Math.round(fraction * 100) + "%";
    if (relation) return detail + " · " + logLayerEvidence(layer, log, items, relation);
    if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLButtonElement)) return detail;
    const controls = surfaces.filter(surface => surface.element !== log);
    rootContext ??= composerNodeEvidence("겹침 판정 요소", layer, element, rect, part, controls, log, items) +
      (order ? "\n대화 행 페인트 순서 · " + order.detail : "");
    if (culprit === layer) return detail + "\n" + rootContext + "\n실패 노드 · 겹침 판정 요소와 동일";
    const child = visibleScreenRect(culprit, true, false);
    return detail + "\n" + rootContext + "\n" + composerNodeEvidence("실패 노드", culprit, element, rect,
      child && screenIntersection(rect, child), controls, log, items);
  };
}
