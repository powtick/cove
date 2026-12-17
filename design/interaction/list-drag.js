// @ts-check
/**
 * Reordering the session list by dragging (design/components.md §1 “Order and pins”). A row heads a block: itself
 * and every visible row under it (a domain's devices, a repository's worktrees and sessions, folded children
 * staying folded). The block moves only among its siblings. A press arms; after a few pixels of travel the whole
 * block lifts and follows the pointer, and the siblings between its slot and the one under it slide by its height.
 * Release drops it there; outside the list the block goes back to its own slot (releasing there moves nothing); Esc,
 * losing the pointer or the window cancels. Near the list's top and
 * bottom edges the list scrolls. Hosts give block positions in unshifted scroll coordinates, virtual rows outside
 * the view included; nothing here changes the model until the drop.
 * @typedef {import("./list-slots.js").Block} Block
 */

import { clampLift, slotOf } from "./list-slots.js";

/**
 * Arms a drag on a press. `onLift` once it lifts; `onOffset` with the block's travel on every move (cheap: a style);
 * `onSlot` when the slot under it changes; `onEnd` once with the slot it lands in (`from` when cancelled).
 * @param {{ scroll: HTMLElement, pointerId: number, startY: number, threshold: number, blocks: readonly Block[],
 *   from: number, onLift: () => void, onOffset: (px: number) => void, onSlot: (slot: number) => void, onEnd: (slot: number) => void }} options
 */
export function armListDrag({ scroll, pointerId, startY, threshold, blocks, from, onLift, onOffset, onSlot, onEnd }) {
  if (scroll.hasAttribute("data-list-sorting") || blocks.length < 2) return;
  const listeners = new AbortController();
  const opts = { signal: listeners.signal, capture: true };
  const startScroll = scroll.scrollTop;
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!first || !last) return;
  let lifted = false;
  let slot = from;
  let frame = 0;
  /** @type {PointerEvent | null} */
  let latest = null;

  /** @param {PointerEvent} e */
  const track = (e) => {
    latest = e;
    const rect = scroll.getBoundingClientRect();
    const offset = clampLift(blocks, from, e.clientY - startY + scroll.scrollTop - startScroll);
    onOffset(offset);
    const pointer = e.clientY - rect.top + scroll.scrollTop;
    const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    const inRange = pointer >= first.top - 2 && pointer <= last.top + last.size + 2;
    const next = inside && inRange ? slotOf(blocks, from, (blocks[from]?.top ?? 0) + offset, pointer) : from;
    if (next !== slot) {
      slot = next;
      onSlot(next);
    }
  };

  // Near an edge the list scrolls, faster the deeper the pointer is; the block keeps following.
  const autoScroll = () => {
    cancelAnimationFrame(frame);
    const e = latest;
    if (!e || !lifted || !scroll.isConnected) return;
    const rect = scroll.getBoundingClientRect();
    const edge = Math.min(44, rect.height * 0.13);
    const inside = e.clientX >= rect.left && e.clientX <= rect.right;
    const depth = e.clientY < rect.top + edge ? e.clientY - rect.top - edge : e.clientY > rect.bottom - edge ? e.clientY - rect.bottom + edge : 0;
    if (!inside || !depth) return;
    const before = scroll.scrollTop;
    scroll.scrollTop = before + Math.sign(depth) * Math.ceil(Math.abs(depth) / 5);
    if (scroll.scrollTop === before) return;
    track(e);
    frame = requestAnimationFrame(autoScroll);
  };

  /**
   * The click that ends a drag is not a click on the row under it. Released at once on a drop; cancelled with the
   * button still down (Esc, losing the pointer or the window) the click comes whenever the button does, so it waits
   * for that release, or gives up on the next press, which is a click of its own.
   * @param {boolean} released
   */
  const swallowClick = (released) => {
    const wait = new AbortController();
    const done = () => wait.abort();
    const watch = { capture: true, signal: wait.signal };
    /** @param {Event} e */
    const swallow = (e) => {
      e.stopPropagation();
      e.preventDefault();
      done();
    };
    window.addEventListener("click", swallow, watch);
    if (released) {
      setTimeout(done, 0);
      return;
    }
    window.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId === pointerId) setTimeout(done, 0);
      },
      watch,
    );
    window.addEventListener("pointerdown", done, watch);
  };

  /**
   * @param {boolean} drop
   * @param {boolean} [down] whether the button is still down (a cancel by Esc, by losing the pointer or the window)
   */
  const finish = (drop, down = false) => {
    listeners.abort();
    cancelAnimationFrame(frame);
    if (scroll.hasPointerCapture(pointerId)) scroll.releasePointerCapture(pointerId);
    if (!lifted) return;
    delete scroll.dataset.listSorting;
    document.documentElement.removeAttribute("data-list-sorting");
    if (!drop) scroll.scrollTop = startScroll;
    if (drop || down) swallowClick(drop);
    onEnd(drop ? slot : from);
  };

  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== pointerId) return;
      if (!lifted) {
        if (Math.abs(e.clientY - startY) <= threshold) return;
        if (!scroll.isConnected) return finish(false);
        lifted = true;
        scroll.setPointerCapture(pointerId);
        scroll.dataset.listSorting = "";
        document.documentElement.setAttribute("data-list-sorting", "");
        onLift();
      }
      e.preventDefault();
      track(e);
      autoScroll();
    },
    opts,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerId !== pointerId) return;
      if (lifted) track(e);
      finish(true);
    },
    opts,
  );
  window.addEventListener(
    "pointercancel",
    (e) => {
      if (e.pointerId === pointerId) finish(false);
    },
    opts,
  );
  scroll.addEventListener(
    "lostpointercapture",
    (e) => {
      if (e.pointerId === pointerId && lifted) finish(false, true);
    },
    { signal: listeners.signal },
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (!lifted) return;
      // While a block is lifted the keyboard does nothing else; Esc puts it back.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") finish(false, true);
    },
    opts,
  );
  window.addEventListener("blur", () => finish(false, true), { signal: listeners.signal });
}
