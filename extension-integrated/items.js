// A model belongs to one inspection of one mounted log. Its keys are DOM
// references. No message strings, URLs, identifiers or class lists are needed.
const ROW = "같은 목록의 독립된 행 배치와 소속을 확인했습니다.";
const COMPOUND_ROW = "같은 목록의 물리 행 안에 여러 대화 가지가 있습니다.";
const PANEL = "복합 행의 가로 후보 패널과 공통 선택 범위를 확인했습니다.";
const TRACK = "여러 대화 항목을 배치하는 같은 목록을 확인했습니다.";
const NO_PEER = "대화 목록의 형제 행과 같은 배치인지 확인할 수 없습니다.";
const ROW_CONFLICT = "같은 목록에서 다른 형제의 표시 영역과 독립된 행을 확인할 수 없습니다.";
const DETACHED = "현재 목록과 함께 배치되는 요소인지 확인할 수 없습니다.";
const SEPARATE_UI = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true" i], [role="menu"], [popover], [inert]';

function chatItemFor(log, node, model) {
  if (!node || node.closest('[role="log"]') !== log || node.closest(SEPARATE_UI)) return null;
  for (let p = node; p && p !== log; p = p.parentElement) {
    if (model.roots.has(p)) return p;
  }
  return null;
}

function chatSlotContains(slot, node, model) {
  const outer = slot.getBoundingClientRect(), inner = node.getBoundingClientRect();
  if (screenRectContains(outer, inner)) return true;
  if (!model.carriers.has(node) && !model.panels.has(node)) return false;
  const clipped = {left:inner.left, right:inner.right, top:inner.top, bottom:inner.bottom};
  // Only clipping inside this very slot can prove that a carrier's overflow
  // is confined. Do not use the intersection with the current viewport.
  for (let p = node.parentElement; p && slot.contains(p); p = p.parentElement) {
    const css = getComputedStyle(p), rect = p.getBoundingClientRect();
    if (css.overflowX !== "visible") {
      clipped.left = Math.max(clipped.left, rect.left);
      clipped.right = Math.min(clipped.right, rect.right);
    }
    if (css.overflowY !== "visible") {
      clipped.top = Math.max(clipped.top, rect.top);
      clipped.bottom = Math.min(clipped.bottom, rect.bottom);
    }
  }
  if (screenRectContains(outer, clipped)) return true;
  // Same integer packing evidence as two neighbors, applied only to the
  // bottom edge of an identified panel/carrier with a local containing block.
  return node.offsetParent && (slot.contains(node.offsetParent) || node.offsetParent === slot.offsetParent) &&
    outer.left <= clipped.left && outer.right >= clipped.right && inner.top >= outer.top &&
    Math.round(inner.height) === node.offsetHeight && inner.top + node.offsetHeight === outer.bottom;
}

// Physical slots describe layout. In a compound slot only an established
// inner item, or a carrier leading to one, vouches for a layer's membership.
// An extra child of the slot has no such provenance.
function chatSlotFor(log, node, model) {
  if (!node || node.closest('[role="log"]') !== log || node.closest(SEPARATE_UI)) return null;
  let slot = null;
  for (let p = node; p && p !== log; p = p.parentElement) {
    const decision = model.decisions.get(p);
    if (decision === ROW_CONFLICT || decision === DETACHED) return null;
    if (!slot && model.slots.has(p)) slot = p;
  }
  if (!slot || slot === node) return slot;
  if (model.compounds.has(slot) && !model.carriers.has(node) && !chatItemFor(log, node, model)) return null;
  if (!chatSlotContains(slot, node, model)) return null;
  for (let p = node; p !== slot; p = p.parentElement) {
    const pos = getComputedStyle(p).position;
    if ((pos === "fixed" || pos === "absolute") && (!p.offsetParent || !slot.contains(p.offsetParent))) return null;
  }
  return slot;
}

function chatItemRelation(log, node, model) {
  const owner = chatItemFor(log, node, model);
  const slot = chatSlotFor(log, node, model);
  let list = null, reason = null;
  for (let p = node; p && log.contains(p); p = p.parentElement) {
    if (model.lists.has(p)) {
      list = p;
      if (p === node) reason = TRACK;
      break;
    }
    if (!reason) reason = model.decisions.get(p);
    if (p === log) break;
  }
  return {owner, slot, list, reason: reason || (slot ? ROW : NO_PEER)};
}

// Virtual lists sometimes advance by the browser's integer border-box
// height while the painted rectangle retains a fractional height. Compare
// the two independent measurements. Using visual origins also covers a
// translateY-based list where every row has offsetTop zero.
function packedRowEdge(before, after) {
  const a = before.box, b = after.box;
  if (!a.offsetParent || a.offsetParent !== b.offsetParent ||
      getComputedStyle(a).position !== "absolute" || getComputedStyle(b).position !== "absolute") return false;
  const first = before.rect, second = after.rect, step = a.offsetHeight;
  return step > 0 && Math.round(first.height) === step &&
    first.top + step === second.top && first.right > second.left && first.left < second.right;
}

// Diagnostics group matching paths without page-provided names or values.
// Keep measurements separate so that distinct rows with the same structure
// share an explanation even when their coordinates differ.
function rejectedBodyStructure(log, body, model) {
  const path = [], measurements = [], families = [];
  const semantic = body.closest(MESSAGE_ITEM);
  const px = n => Number.isFinite(n) ? String(n) : "미확인";
  const overlap = (a,b) => Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  for (let p = body, depth = 0; p && p !== log; p = p.parentElement, depth++) {
    const css = getComputedStyle(p), parent = p.offsetParent;
    const position = ["static", "relative", "absolute", "fixed", "sticky"].includes(css.position) ? css.position : "미확인";
    const offset = !parent ? "없음" : parent === log ? "log" : log.contains(parent) ? "log 안" : "log 밖";
    const decision = model.decisions.get(p);
    const kind = [p === body ? "본문" : "", p === semantic ? "의미 항목" : "",
      model.roots.has(p) ? "등록 행" : "", model.lists.has(p) ? "목록" : "",
      p.closest('[role="log"]') !== log ? "중첩 log" : ""].filter(Boolean);
    path.push(depth + " " + publicLayerTag(p) + (kind.length ? "(" + kind.join(", ") + ")" : "") +
      " " + position + ", offsetParent " + publicLayerTag(parent) + " " + offset + (decision ? ", " + decision : ""));
    if (!(decision || ["absolute","fixed","sticky"].includes(position) || p === semantic || depth === 0)) continue;
    const stats = model.diagnostic?.slots.get(p);
    const rect = stats?.slot.rect || p.getBoundingClientRect();
    const box = stats?.slot.box || p;
    let line = depth + "단 " + publicLayerTag(p) + " · x " + px(rect.left) + ", y " + px(rect.top) +
      ", w " + px(rect.width) + ", h " + px(rect.height) + ", offsetTop " + px(box.offsetTop) +
      ", offsetHeight " + px(box.offsetHeight);
    if (stats) {
      for (const [label, peer] of [["앞",stats.preceding],["뒤",stats.next]]) {
        line += " · " + label + " 비교 행 " + (peer ? "y " + px(peer.rect.top) + ", h " + px(peer.rect.height) +
          ", offsetTop " + px(peer.box.offsetTop) + ", offsetHeight " + px(peer.box.offsetHeight) +
          ", 같은 offsetParent " + (box.offsetParent === peer.box.offsetParent ? "예" : "아니오") +
          ", 수직 교차 " + px(overlap(rect, peer.rect)) + "px, anchor " + peer.anchors : "없음");
      }
    } else line += " · 형제 슬롯 비교 미평가";
    measurements.push(line);
    const counts = model.diagnostic?.branches.get(p.parentElement);
    if (counts) {
      const runs = [];
      for (const sibling of p.parentElement.children) {
        const value = counts.get(sibling) || 0;
        const last = runs.at(-1);
        if (last?.value === value) last.length++;
        else runs.push({value, length:1});
      }
      families.push(depth + "단 형제별 anchor 수(DOM 순) " + runs.map(({value,length}) =>
        length === 1 ? String(value) : value + "×" + length).join(", "));
    }
  }
  return {profile:path.join(" → ") + " → log", measurements, families};
}

function buildChatItems(log, diagnostic = false) {
  const model = {roots: new Set(), slots: new Set(), compounds: new Set(), carriers: new Set(),
    panels: new Map(), ambiguousPanels: new Set(), lists: new Set(), decisions: new Map()};
  const {roots, lists, decisions} = model;
  const local = new Map([[log, true]]);
  function attached(node) {
    if (local.has(node)) return local.get(node);
    const position = getComputedStyle(node).position;
    const anchored = !["absolute", "fixed"].includes(position) ||
      (node.offsetParent && log.contains(node.offsetParent));
    const valid = !!anchored && !node.matches(SEPARATE_UI) && attached(node.parentElement);
    local.set(node, valid);
    return valid;
  }

  // Semantic items can establish a list without a text body. In anonymous
  // markup the observed body identifies a conversation branch, not the set of
  // all items. A sibling's content type never determines its slot.
  const anchors = new Set();
  for (const node of log.querySelectorAll(MESSAGE_ITEM + ", div.chat")) {
    if (node.parentElement.closest("div.chat") || !inMessageTree(log, node)) continue;
    const semantic = node.closest(MESSAGE_ITEM);
    anchors.add(semantic && log.contains(semantic) && semantic !== log ? semantic : node);
  }
  // Each local parent records how many distinct anchor branches it contains.
  const branches = new Map();
  for (const anchor of anchors) {
    for (let child = anchor; child !== log; child = child.parentElement) {
      const parent = child.parentElement;
      if (!branches.has(parent)) branches.set(parent, new Map());
      const children = branches.get(parent);
      children.set(child, (children.get(child) || 0) + 1);
    }
  }
  if (diagnostic) model.diagnostic = {branches, slots: new Map()};
  const captionGroups = new Set();
  for (const [parent, children] of branches) {
    if (parent === log || children.size !== 1 || parent.childElementCount !== 2) continue;
    const [[branch, count]] = children;
    if (count !== 1) continue;
    const other = parent.firstElementChild === branch ? parent.lastElementChild : parent.firstElementChild;
    const label = other.matches("span.caption1") ? other :
      other.childElementCount === 1 && other.firstElementChild.matches("span.caption1") ? other.firstElementChild : null;
    if (label && inMessageTree(parent, label)) captionGroups.add(parent);
  }

  function identifyPanels(parent, slots) {
    const panels = slots.filter(slot => slot.anchors);
    if (panels.length < 2) return false;
    let compound = parent;
    while (compound && compound !== log && !model.compounds.has(compound)) compound = compound.parentElement;
    if (!model.compounds.has(compound)) return false;
    const ordered = panels.sort((a,b) => a.rect.left - b.rect.left);
    const first = ordered[0];
    if (Math.min(...ordered.map(p => p.rect.bottom)) <= Math.max(...ordered.map(p => p.rect.top))) return false;
    const css = getComputedStyle(parent);
    if (first.rect.left === ordered.at(-1).rect.left &&
        !(/flex/.test(css.display) && css.flexDirection.startsWith("row"))) return false;
    const range = messageInlineBounds(log, parent);
    const clip = {left:range.left, right:range.right};
    // Every alternative occupies the entire same local reading lane. Two
    // visible columns, a partial swipe, intersecting panels, or a differently
    // sized sidebar cannot establish a selection.
    const aligned = first.box.offsetParent && ordered.every(({box,rect}, i) =>
      box.offsetParent === first.box.offsetParent && rect.width === clip.right - clip.left &&
      (!i || ordered[i-1].rect.right === rect.left));
    const active = ordered.filter(({rect}) => rect.left === clip.left && rect.right === clip.right);
    const stable = aligned && active.length === 1 && ordered.every(slot => slot === active[0] ||
      slot.rect.right <= clip.left || slot.rect.left >= clip.right);
    if (!stable) model.ambiguousPanels.add(parent);
    for (const slot of slots) {
      if (!slot.anchors || !stable) decisions.set(slot.node, ROW_CONFLICT);
      else {
        model.panels.set(slot.node, {active:slot === active[0], clip});
        decisions.set(slot.node, PANEL);
      }
    }
    return true;
  }

  function identifyRows(parent, counts) {
    if (parent.childElementCount < 2 || captionGroups.has(parent) || !attached(parent)) return;
    const slots = [];
    for (const node of parent.children) {
      if (!(node instanceof HTMLElement) || node.matches("style, script, template, link")) continue;
      if (!attached(node) || node.matches('[role="log"], iframe, object, embed')) {
        decisions.set(node, DETACHED);
        continue;
      }
      // display:contents contributes no box. A lone child can supply the
      // actual slot without combining unrelated sibling rectangles.
      let box = node;
      while (getComputedStyle(box).display === "contents" && box.childElementCount === 1 &&
          !hasDirectLayoutText(box, getComputedStyle(box))) box = box.firstElementChild;
      const rect = box.getBoundingClientRect();
      if (rect.width && rect.height && attached(box)) slots.push({node, box, rect, anchors: counts.get(node) || 0});
    }
    if (identifyPanels(parent, slots)) return;
    // The boxes move together on vertical scroll. A recycled media row can
    // be appended to the DOM out of order; only text extraction needs a
    // trusted reading order. A non-text overlay must not revoke the source
    // of a neighboring established text row.
    slots.sort((a,b) => a.rect.top - b.rect.top);
    function markConflicts(peers) {
      let furthest = null, olderBottom = -Infinity;
      let previousConflict = false;
      for (const [index, slot] of peers.entries()) {
        const next = peers[index + 1];
        const nextConflict = !!next && slot.rect.bottom > next.rect.top && !packedRowEdge(slot, next);
        // A valid packed edge can explain contact with one immediately
        // adjacent slot only. Spanning any further sibling is ambiguous.
        slot.conflict = previousConflict || nextConflict || slot.rect.top < olderBottom ||
          slot.rect.bottom > (peers[index + 2]?.rect.top ?? Infinity);
        if (diagnostic) model.diagnostic.slots.set(slot.node, {slot, preceding:furthest, next});
        previousConflict = nextConflict;
        olderBottom = Math.max(olderBottom, peers[index - 1]?.rect.bottom ?? -Infinity);
        if (!furthest || slot.rect.bottom > furthest.rect.bottom) furthest = slot;
      }
    }
    markConflicts(slots);
    markConflicts(slots.filter(slot => slot.anchors));
    const references = slots.filter(slot => slot.anchors > 0 && !slot.conflict);
    let left = Infinity, right = -Infinity;
    for (const {rect} of references) {
      left = Math.min(left, rect.left);
      right = Math.max(right, rect.right);
    }
    const members = [];
    for (const slot of slots) {
      const {node, rect, conflict} = slot;
      if (conflict) {
        decisions.set(node, ROW_CONFLICT);
      } else if (rect.right > left && rect.left < right) {
        members.push(slot);
      } else {
        decisions.set(node, NO_PEER);
      }
    }
    if (members.length < 2) return;
    lists.add(parent);
    decisions.set(parent, TRACK);
    for (const {node, box, anchors:count} of members) {
      model.slots.add(box);
      if (count > 1) model.compounds.add(box);
      else roots.add(box);
      const reason = count > 1 ? COMPOUND_ROW : ROW;
      decisions.set(node, reason);
      decisions.set(box, reason);
    }
  }

  function visit(parent) {
    const counts = branches.get(parent);
    // A list-like subtree cannot rehabilitate the already rejected overlay
    // that contains it. Preserve its outer decision for the surface check.
    const outer = decisions.get(parent);
    if (!counts || outer === ROW_CONFLICT || outer === DETACHED) return;
    identifyRows(parent, counts);
    for (const node of counts.keys()) {
      if (!roots.has(node) && decisions.get(node) !== ROW && (!anchors.has(node) || counts.get(node) > 1)) visit(node);
    }
    // A neutral spacer may enclose a virtual list. Only a sole, local track
    // with contained geometry proves this relationship.
    const child = parent.firstElementChild;
    if (parent === log || model.compounds.has(parent) || parent.childElementCount !== 1 || !lists.has(child) || !attached(parent) ||
        !inMessageTree(log, parent) || hasDirectLayoutText(parent, getComputedStyle(parent))) return;
    if (screenRectContains(parent.getBoundingClientRect(), child.getBoundingClientRect())) {
      lists.add(parent);
      decisions.set(parent, TRACK);
    }
  }
  visit(log);

  // A single message or hidden alternative need not form a repeated list.
  // Keep only its own evidenced item. This never endorses unrelated siblings.
  for (const anchor of anchors) {
    if (chatItemFor(log, anchor, model)) continue;
    if (!attached(anchor)) {
      // display:none removes the offsetParent too. A known body's hidden
      // branch can still be counted and excluded; it is never a visible slot.
      if (!anchor.getClientRects().length && !anchor.closest(SEPARATE_UI)) {
        roots.add(anchor);
        decisions.set(anchor, "표시 상자가 없는 대화 표식을 별도 가지로 확인했습니다.");
      }
      continue;
    }
    let item = anchor, unsafe = false;
    for (let p = anchor; p !== log; p = p.parentElement) {
      const pos = getComputedStyle(p).position;
      if (decisions.get(p) === ROW_CONFLICT && (["absolute", "fixed", "sticky"].includes(pos) ||
          getComputedStyle(p).transform !== "none")) unsafe = true;
      if (!anchor.matches(MESSAGE_ITEM) && item === anchor && captionGroups.has(p)) item = p;
    }
    if (!unsafe) {
      roots.add(item);
      decisions.set(item, "독립된 대화 표식의 소속을 확인했습니다.");
    }
  }
  for (const root of roots) {
    for (let p = root.parentElement; p && p !== log && !model.carriers.has(p); p = p.parentElement) {
      if (!attached(p) || decisions.get(p) === ROW_CONFLICT || decisions.get(p) === DETACHED) break;
      model.carriers.add(p);
    }
  }
  return model;
}
