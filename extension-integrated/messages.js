// Light-DOM ownership and selection in one verified, currently mounted log.
// These routines never enter widgets, embedded documents or shadow trees.
const MESSAGE_ITEM = 'article, li, [role="article"], [role="listitem"]';
const MESSAGE_WIDGET = 'button, a[href], input, select, textarea, form, details, aside, header, nav, footer, dialog, [popover], [aria-haspopup], [aria-expanded], [onclick], [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"]), [role]:not([role="article"]):not([role="listitem"]):not([role="list"]):not([role="group"]):not([role="presentation"]):not([role="none"]):not([role="paragraph"])';
const INACTIVE_BRANCH = '[hidden], [inert], [aria-hidden="true" i]';
const TEXT_TAGS = new Set("DIV P SPAN B STRONG I EM U S DEL INS SMALL SUB SUP MARK CODE PRE BLOCKQUOTE UL OL LI BR HR RUBY RT RP BDI BDO WBR H1 H2 H3 H4 H5 H6".split(" "));
const LINE_TAGS = new Set("DIV P PRE BLOCKQUOTE LI BR HR".split(" "));

function opaqueMessageHost(el) {
  return typeof globalThis.chrome?.dom?.openOrClosedShadowRoot !== "function" || !!chrome.dom.openOrClosedShadowRoot(el);
}

function inMessageTree(log, node) {
  for (let el = node; el && el !== log; el = el.parentElement) {
    if (!(el instanceof HTMLElement) || el.localName.includes("-") || opaqueMessageHost(el) || el.matches(MESSAGE_WIDGET)) return false;
  }
  return log.contains(node) && !opaqueMessageHost(log);
}

function inspectEmbeddedFrames(log, items, evidence) {
  if (!window.length) return null;
  const owners = new Map(Array.from(document.querySelectorAll("iframe"), el => [el.contentWindow, el]));
  for (let index = 0; index < window.length; index++) {
    const frame = owners.get(window.frames[index]);
    const item = frame && chatItemFor(log, frame, items);
    // The child document's contents and URL are never accessed. Require a
    // direct owner in the same item and contain even a positioned child.
    if (item && item !== frame) {
      if (!frame.getClientRects().length) continue;
      let local = screenRectContains(item.getBoundingClientRect(), frame.getBoundingClientRect());
      for (let el = frame; local && el !== log; el = el.parentElement) {
        // A fixed node can happen to fit inside a very tall row. Its actual
        // containing block must move with this item, not with the viewport.
        if (getComputedStyle(el).position === "fixed") local = !!el.offsetParent && item.contains(el.offsetParent);
      }
      if (local) continue;
    }
    const reason = "대화 프레임 안의 추가 프레임이 확인된 대화 항목의 범위에 속하지 않습니다.";
    screenEvidence(evidence, "A", "내장 프레임", "항목 소속과 표시 범위", "fail", reason);
    return {state: "unknown", reason};
  }
  screenEvidence(evidence, "A", "내장 프레임", "항목 소속과 표시 범위", "pass", "대화 항목 내부에 포함된 프레임을 본문에서 제외했습니다.");
  return null;
}

// Inspect text-node presence without retrieving a value. On a manual read
// the same traversal yields only passive prose nodes of the selected body.
function* messageParts(root) {
  for (const child of root.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.length) yield child;
    } else if (child instanceof HTMLElement && TEXT_TAGS.has(child.tagName) && !opaqueMessageHost(child) &&
               !child.matches(MESSAGE_WIDGET) && !child.matches(INACTIVE_BRANCH) &&
               !child.matches("div.chat, span.caption1")) {
      const css = getComputedStyle(child);
      if (css.display === "none" || css.visibility !== "visible" || css.opacity === "0" || css.contentVisibility === "hidden") continue;
      const line = LINE_TAGS.has(child.tagName);
      if (line) yield "\n";
      yield* messageParts(child);
      if (line) yield "\n";
    }
  }
}

// ECMAScript trim whitespace beyond the four XML whitespace characters.
// XPath only returns the predicate; the isolated script receives no string.
const NONBLANK_TEXT = "boolean(normalize-space(translate(., '\u000b\u000c\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff', '')))";
function hasMessageText(root) {
  // Ask the DOM for a boolean on each permitted Text node. Whitespace used
  // to indent media/buttons must not make an otherwise empty card a reply.
  for (const part of messageParts(root)) {
    if (typeof part !== "string" &&
        document.evaluate(NONBLANK_TEXT, part, null, XPathResult.BOOLEAN_TYPE, null).booleanValue) return true;
  }
  return false;
}

function readMessageText(root, limit) {
  let value = "";
  for (const part of messageParts(root)) {
    if (typeof part === "string") {
      if (value && !value.endsWith("\n")) value += "\n";
      continue;
    }
    // Read only a short prefix at a time, even for a large formatted reply.
    for (let offset = 0; offset < part.length; offset += limit + 1) {
      let text = part.length <= limit + 1 ? part.data : part.substringData(offset, limit + 1);
      if (!value) text = text.trimStart();
      if (!text) continue;
      value += text;
      if (value.length > limit) return value.slice(0, limit).trimEnd() + "…";
    }
  }
  return value.trim();
}

function localSpeaker(item, body) {
  if (item === body) return null;
  // Stop at the first enclosing branch shared by multiple answer bodies.
  // A label outside this branch could belong to another character/answer.
  for (let p = body.parentElement; p; p = p.parentElement) {
    if ([...p.querySelectorAll("div.chat")].filter(el => !el.parentElement.closest("div.chat") && inMessageTree(p, el)).length !== 1) return null;
    const labels = [...p.querySelectorAll("span.caption1")].filter(label =>
      !label.closest("div.chat") && inMessageTree(p, label) && !label.closest(INACTIVE_BRANCH) &&
      label.closest(MESSAGE_ITEM) === body.closest(MESSAGE_ITEM) &&
      label.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}));
    if (labels.length) return labels.length === 1 ? labels[0] : null;
    if (p === item) break;
  }
  return null;
}

function messageInlineBounds(log, parent) {
  let left = 0, right = document.documentElement.clientWidth;
  for (let p = parent; p; p = p.parentElement) {
    if (p !== log && getComputedStyle(p).overflowX === "visible") continue;
    // Measure fractional edges on both sides. clientWidth alone rounds a
    // legitimate 100%-width answer at a fractional container boundary.
    const box = p.getBoundingClientRect();
    left = Math.max(left, box.left + p.clientLeft);
    right = Math.min(right, box.right - (p.offsetWidth - p.clientWidth - p.clientLeft));
  }
  return {left, right};
}

function horizontalSelection(log, body, rect, items) {
  if (body.closest(INACTIVE_BRANCH)) return "inactive";
  for (let p = body; p; p = p.parentElement) {
    if (getComputedStyle(p).display === "none") return "inactive";
    const panel = items.panels.get(p);
    if (panel && !panel.active) {
      return rect.right <= panel.clip.left || rect.left >= panel.clip.right ? "outside" : "uncertain";
    }
    if (p === log) break;
  }
  const {left, right} = messageInlineBounds(log, body.parentElement);
  if (right <= left || !rect.width || !rect.height) return "uncertain";
  if (rect.right <= left || rect.left >= right) return "outside";
  if (rect.left < left || rect.right > right ||
      !body.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return "uncertain";
  return "selected";
}

function inspectMessages(log, items, evidence) {
  let first = inspectEmbeddedFrames(log, items, evidence), skipped = 0;
  if (first && !evidence) return {screen: first};
  const rejected = evidence ? new Map() : null;
  const diagnosticBodies = evidence ? [] : null;
  function issue(code, reason, state = "unknown") {
    first ??= {state, reason};
    screenEvidence(evidence, "A", "선택 본문", code, "fail", reason);
  }
  const rows = [], chosen = [], motionTargets = new Set();
  if (items.ambiguousPanels.size) issue("가로 답변 패널", "복합 행의 가로 패널에서 현재 한 가지 답변을 확인할 수 없습니다.", "transitioning");
  for (const body of log.querySelectorAll("div.chat")) {
    if (body.parentElement.closest("div.chat") || !inMessageTree(log, body) || !hasMessageText(body)) {
      skipped++;
      continue;
    }
    diagnosticBodies?.push(body);
    const item = chatItemFor(log, body, items);
    if (!item) {
      first ??= {state:"unknown", reason:"활성 log의 본문 표식이 속하는 대화 항목을 확인할 수 없습니다."};
      if (rejected) {
        const {profile, measurements, families} = rejectedBodyStructure(log, body, items);
        if (!rejected.has(profile)) rejected.set(profile, {count:0, details:new Set(), families:new Set()});
        const group = rejected.get(profile);
        group.count++;
        for (const detail of measurements) group.details.add(detail);
        for (const family of families) group.families.add(family);
      }
      continue;
    }
    const rect = body.getBoundingClientRect(), state = horizontalSelection(log, body, rect, items);
    const row = {body, item, rect, state};
    rows.push(row);
    if (state === "selected") chosen.push(row);
    for (let p = body; p && p !== log; p = p.parentElement) motionTargets.add(p);
  }
  if (rejected) for (const [profile, group] of rejected) {
    screenEvidence(evidence, "A", "선택 본문", "본문 항목 소속", "fail", [
      "같은 구조의 소속 미확인 후보 " + group.count + "개", "부모 경로(본문에서 log까지) " + profile,
      ...group.families, "행 측정(CSS px, 앞은 앞선 비교 행 중 하단이 가장 먼 행)", ...group.details
    ].join("\n"));
  }
  if (document.getAnimations().some(a => (a.pending || a.playState === "running") && motionTargets.has(a.effect?.target))) {
    issue("답변 전환", "본문 또는 답변 배치의 애니메이션이 끝난 뒤 다시 검사해 주세요.", "transitioning");
  }
  if (rows.some(row => row.state === "uncertain")) {
    issue("가로 선택 경계", "본문의 가로 선택 경계가 불명확합니다. 답변 전환이 끝난 뒤 다시 검사해 주세요.", "transitioning");
  }
  const selectedItems = new Set(chosen.map(row => row.item)), seenItems = new Set();
  if (selectedItems.size !== chosen.length) {
    issue("항목 내 답변 선택", "하나의 대화 항목에서 여러 답변 가지가 활성 상태여서 선택을 확인할 수 없습니다.", "transitioning");
  }
  for (const row of rows) {
    if (seenItems.has(row.item) && !selectedItems.has(row.item)) {
      issue("항목 내 답변 부재", "여러 답변 가지를 가진 항목에서 활성 답변을 확인할 수 없습니다.", "transitioning");
      break;
    }
    seenItems.add(row.item);
  }
  if (chosen.some((row, index) => index > 0 && row.rect.bottom <= chosen[index - 1].rect.top)) {
    issue("로드된 항목의 순서", "대화 본문의 DOM 순서와 표시 순서가 달라 마지막 선택 항목을 확인할 수 없습니다.");
  }
  // Two simultaneously occupied answer rectangles are ambiguous. Compare
  // both axes; a tall neighboring image or scroll position is irrelevant.
  const occupied = [...chosen].sort((a, b) => a.rect.top - b.rect.top);
  if (occupied.some(({rect}, index) => {
    for (let j = index + 1; j < occupied.length && occupied[j].rect.top < rect.bottom; j++) {
      const other = occupied[j].rect;
      if (other.left < rect.right && other.right > rect.left) return true;
    }
    return false;
  })) issue("선택 후보 겹침", "동일한 위치를 차지하는 본문이 여러 개여서 선택을 확인할 수 없습니다.", "transitioning");
  if (!chosen.length) issue("가로 선택 후보", "활성 대화 영역에서 선택된 텍스트 본문을 확인할 수 없습니다.");
  const inactive = rows.filter(row => row.state === "inactive").length;
  const outside = rows.filter(row => row.state === "outside").length;
  if (evidence) {
    observeNontextOverlap(log, items, diagnosticBodies, evidence);
    const withoutText = items.roots.size - new Set(rows.map(row => row.item)).size;
    screenEvidence(evidence, "A", "선택 본문", "현재 log의 항목과 선택", "pass",
      `소속 항목 ${items.roots.size}개, 확인된 배치 행 ${items.slots.size}개(복합 ${items.compounds.size}개), 텍스트 후보가 없는 항목 ${withoutText}개, 텍스트 노드 후보 ${rows.length}개, 선택 ${chosen.length}개, 비활성 가지 ${inactive}개, 가로 밖 ${outside}개, 비지원·빈 본문 표식 ${skipped}개. 현재 DOM 순서 기준입니다.`);
  }
  if (first) return {screen: first};
  const latest = chosen.at(-1);
  const speaker = localSpeaker(latest.item, latest.body);
  screenEvidence(evidence, "C", "화자", "선택 항목 내부 표식", speaker ? "pass" : "unevaluated",
    speaker ? "같은 항목에서 유일한 화자 표식을 확인했습니다." : "같은 항목에 유일한 화자 표식이 없어 화자 미확인으로 표시합니다.");
  // CSSOM can swap which inline branch is rendered without changing the
  // parent box or generating a mutation. Keep node references only.
  const parts = [...messageParts(latest.body), ...(speaker ? messageParts(speaker) : [])];
  return {screen: {state:"ready", reason:""}, layout:{log, items:items.roots, slots:items.slots, rows, chosen, speaker, parts}};
}

function sameMessageLayout(before, after) {
  return before.log === after.log && before.items.size === after.items.size &&
    [...before.items].every(item => after.items.has(item)) &&
    before.slots.size === after.slots.size && [...before.slots].every(slot => after.slots.has(slot)) &&
    before.speaker === after.speaker && before.parts.length === after.parts.length &&
    before.parts.every((part, index) => part === after.parts[index]) && before.rows.length === after.rows.length &&
    before.rows.every((row, index) => {
      const next = after.rows[index];
      return row.body === next.body && row.item === next.item && row.state === next.state &&
        row.rect.left === next.rect.left && row.rect.right === next.rect.right;
    });
}
