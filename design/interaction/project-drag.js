// @ts-check
/**
 * Desktop arms on press, touch after a hold. Hosts provide unshifted scroll coordinates,
 * including virtual rows outside the viewport. Previewing a slot never changes the model.
 * @typedef {{key: string, top: number, height: number}} Header
 * @typedef {{headers: Header[], end: number}} Layout
 */

/** @param {Layout} layout @param {string[]} order @param {string} source */
function slots({ headers, end }, order, source) {
  const allowed = new Set(order);
  const groups = headers.flatMap((header, i) => (allowed.has(header.key) ? [{ ...header, size: (headers[i + 1]?.top ?? end) - header.top }] : []));
  const index = groups.findIndex((group) => group.key === source);
  const home = groups[index];
  const first = groups[0];
  const last = groups.at(-1);
  if (!home || !first || !last || groups.length < 2) return null;

  // Hit-test the slots at rest, never a frame in the middle of a slide. Stay in an
  // open gap until the pointer leaves it. Returning to the original header cancels.
  /** @param {number} y @param {Header[]} positions @param {number} slot */
  const target = (y, positions, slot) => {
    if (y < first.top || y >= last.top + last.size || (y >= home.top && y < home.top + home.height)) return index;
    const at = positions.findLastIndex((group) => group.top <= y);
    const current = positions[at];
    if (!current || at === slot) return slot;
    const before = y < current.top + current.height / 2 ? at : at + 1;
    return before > slot ? before - 1 : before;
  };

  /** @param {number} to */
  const place = (to) => {
    const sorted = groups.slice();
    sorted.splice(index, 1);
    sorted.splice(to, 0, home);
    let top = first.top;
    const positions = sorted.map((group) => {
      const pos = { key: group.key, height: group.height, top };
      top += group.size;
      return pos;
    });
    return { positions, top: positions[to]?.top ?? home.top, before: sorted[to + 1]?.key ?? null };
  };
  return { index, target, place };
}

/** @param {HTMLElement} title @param {HTMLElement} scroll @param {number} startY */
function lift(title, scroll, startY) {
  const box = title.getBoundingClientRect();
  const copy = /** @type {HTMLElement} */ (title.cloneNode(true));
  for (const attr of ["id", "data-row-key", "data-fold", "data-project-header"]) copy.removeAttribute(attr);
  copy.querySelector("[data-row-actions]")?.remove();
  copy.dataset.projectDrag = "";
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  scroll.dataset.projectSorting = "";
  scroll.append(copy);
  const height = copy.getBoundingClientRect().height;
  const style = getComputedStyle(copy);
  const gutter = parseFloat(style.marginInlineStart);
  const bottom = parseFloat(getComputedStyle(title).paddingBottom) - parseFloat(style.paddingBottom);
  const inset = box.height - height - bottom;
  const grip = Math.max(0, Math.min(height, startY - box.top - inset));
  return { copy, height, inset, grip, gutter };
}

/**
 * @param {{scroll: HTMLElement, title: HTMLElement, source: string, pointerId: number, startY: number,
 * threshold: number, order: string[], layout: Layout, onLift?: () => void,
 * preview: (positions: Header[] | null) => void, onMove: (before: string | null) => void}} options
 */
export function armProjectDrag({ scroll, title, source, pointerId, startY, threshold, order, layout, onLift, preview, onMove }) {
  if (scroll.hasAttribute("data-project-sorting")) return;
  const slotsForDrag = slots(layout, order, source);
  if (!slotsForDrag) return;
  const { index, target, place } = slotsForDrag;
  const listeners = new AbortController();
  const opts = { signal: listeners.signal, capture: true };
  /** @type {ReturnType<typeof lift> | null} */
  let drag = null;
  let frame = 0;
  let slot = index;
  let gap = place(index);

  /** @param {number} next */
  const show = (next) => {
    if (slot === next) return;
    slot = next;
    gap = place(next);
    preview(gap.positions);
  };

  /** @param {PointerEvent} e */
  const paint = (e) => {
    if (!drag || !scroll.isConnected) return;
    const rect = scroll.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const inside = e.clientX >= rect.left && e.clientX < rect.right && y >= 0 && y < rect.height;
    // Keep the lifted shadow inside the same gutter as the sides. Hit-test with the actual pointer.
    const top = scroll.scrollTop + Math.min(rect.height - drag.height - drag.gutter, Math.max(drag.gutter, y - drag.grip));
    drag.copy.style.transform = `translateY(${top}px)`;
    show(inside ? target(y + scroll.scrollTop, gap.positions, slot) : index);
  };

  /** @param {PointerEvent} e */
  const autoScroll = (e) => {
    const rect = scroll.getBoundingClientRect();
    if (!drag || !scroll.isConnected || e.clientX < rect.left || e.clientX >= rect.right) return;
    const edge = drag.height;
    const distance = Math.min(0, e.clientY - rect.top - edge) + Math.max(0, e.clientY - rect.bottom + edge);
    if (!distance) return;
    const top = scroll.scrollTop;
    scroll.scrollTop += Math.sign(distance) * Math.ceil(Math.min(edge, Math.abs(distance)) / 4);
    if (scroll.scrollTop === top) return;
    paint(e);
    frame = requestAnimationFrame(() => autoScroll(e));
  };

  /** @param {PointerEvent} [release] */
  const finish = (release) => {
    listeners.abort();
    cancelAnimationFrame(frame);
    if (scroll.hasPointerCapture(pointerId)) scroll.releasePointerCapture(pointerId);
    if (!drag) return;
    if (release) paint(release);
    else show(index);
    const { copy, inset } = drag;
    copy.dataset.projectSettling = "";
    copy.style.transform = `translateY(${gap.top + inset}px)`;
    const done = () => {
      copy.remove();
      delete scroll.dataset.projectSorting;
      preview(null);
      if (slot !== index && scroll.isConnected) onMove(gap.before);
    };
    // Wait for both the title and any rows still making space. No transitions under reduced motion.
    const slides = scroll.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition && a.transitionProperty === "transform");
    if (slides.length) void Promise.allSettled(slides.map((a) => a.finished)).then(done);
    else done();
  };

  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== pointerId) return;
      if (!drag) {
        if (Math.abs(e.clientY - startY) <= threshold) return;
        if (!title.isConnected) return finish();
        scroll.setPointerCapture(pointerId);
        onLift?.();
        drag = lift(title, scroll, startY);
        preview(gap.positions);
      }
      e.preventDefault();
      cancelAnimationFrame(frame);
      paint(e);
      frame = requestAnimationFrame(() => autoScroll(e));
    },
    opts,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerId === pointerId) finish(e);
    },
    opts,
  );
  window.addEventListener(
    "pointercancel",
    (e) => {
      if (e.pointerId === pointerId) finish();
    },
    opts,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !drag) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish();
    },
    opts,
  );
  window.addEventListener("blur", () => finish(), { signal: listeners.signal });
}
