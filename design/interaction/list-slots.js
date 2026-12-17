// @ts-check
/**
 * Where a lifted block lands among its siblings in the session list (design/components.md §1 “Order and pins”):
 * pure geometry, shared by the desktop drag (list-drag.js) and its tests. Blocks are in unshifted scroll
 * coordinates, virtual rows outside the view included.
 * @typedef {{ top: number, size: number }} Block
 */

/** How far past a farther sibling's top the pointer goes before that sibling yields. */
const PAST = 6;

/**
 * The slot a lifted block is over. `top`: the lifted block's top; `pointer`: the pointer; both in scroll coordinates.
 * The next sibling yields once the block covers half of it; a farther one once the pointer passes its top; one
 * above once the block's top passes its middle. A block taller than its neighbours never skips past a second one.
 * @param {readonly Block[]} blocks
 * @param {number} from
 * @param {number} top
 * @param {number} pointer
 * @returns {number}
 */
export function slotOf(blocks, from, top, pointer) {
  const home = blocks[from];
  if (!home) return from;
  let target = from;
  const next = blocks[from + 1];
  if (next && top + home.size >= next.top + next.size / 2) target = from + 1;
  for (let i = from + 1; i < blocks.length; i++) {
    const b = blocks[i];
    if (b && pointer >= b.top + PAST) target = i;
  }
  for (let i = from - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b && top <= b.top + b.size / 2) target = i;
  }
  return target;
}

/**
 * How far the lifted block may travel: from the first sibling's top to the last sibling's bottom.
 * @param {readonly Block[]} blocks
 * @param {number} from
 * @param {number} offset
 */
export function clampLift(blocks, from, offset) {
  const home = blocks[from];
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!home || !first || !last) return 0;
  return Math.min(last.top + last.size - home.top - home.size, Math.max(first.top - home.top, offset));
}
