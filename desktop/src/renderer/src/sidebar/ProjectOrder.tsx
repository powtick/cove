import { armProjectDrag } from "@design/interaction/project-drag.js";
import type { PointerEvent } from "react";
import { flushSync } from "react-dom";
import "@design/interaction/project-drag.css";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { useT } from "../i18n";
import { moveProject, projectOrder, type Row, stepBefore } from "../shared";
import { useStore } from "../store";

const DRAG_THRESHOLD = 4;

function move(source: string, before: string | null) {
  const { snap, log } = useStore.getState();
  const moved = moveProject(snap, source, before);
  if (moved) useStore.setState({ snap: moved.snap, log: [...log, { action: "move_project", ...moved.request }] });
}

/**
 * React can reinsert a whole block of virtual rows when their order changes. Those nodes lose their
 * previous computed position, so Chromium cannot start the transform transition. Restore just those
 * start positions in one layout pass. Rows already sliding keep their native CSS reversal.
 */
function moveRows(tree: HTMLElement, update: () => void) {
  const rows = [...tree.querySelectorAll<HTMLElement>('[role="none"][data-index]')];
  const previous = rows.map((row) => ({ row, target: row.style.transform, from: getComputedStyle(row).transform }));
  flushSync(update);
  const reinserted = previous.filter(({ row, target }) => row.isConnected && row.style.transform !== target && !row.getAnimations().some(isSlide));
  if (!reinserted.length) return;
  for (const entry of reinserted) {
    entry.target = entry.row.style.transform;
    entry.row.style.transition = "none";
    entry.row.style.transform = entry.from;
  }
  tree.getBoundingClientRect();
  for (const { row, target } of reinserted) {
    // motion: Drag-reordering projects (desktop sidebar)
    row.style.removeProperty("transition");
    row.style.transform = target;
  }
}

function isSlide(a: Animation) {
  return a instanceof CSSTransition && a.transitionProperty === "transform";
}

export type ProjectPreview = { rows: Row[]; source: string };

export function beginReorder(e: PointerEvent<HTMLDivElement>, rows: Row[], height: (row: Row, index: number) => number, setPreview: (preview: ProjectPreview | null) => void) {
  const state = useStore.getState();
  if (live || state.query.trim() || e.button !== 0 || !(e.target instanceof Element) || e.target.closest("[data-row-actions]")) return;
  const title = e.target.closest<HTMLElement>("[data-project-header]");
  const key = title?.dataset.rowKey;
  if (!title || !key) return;
  const order = projectOrder(state.snap, key);
  if (order.length < 2) return;
  const headers: { key: string; top: number; height: number }[] = [];
  const groups = new Map<string, Row[]>();
  const device = new Set(order);
  let start = 0;
  let end = 0;
  let count = 0;
  let block: Row[] | undefined;
  for (const [i, row] of rows.entries()) {
    if (row.kind === "archive") break;
    if (row.kind === "group") {
      headers.push({ key: row.key, top: end, height: height(row, i) });
      block = undefined;
      if (device.has(row.key)) {
        if (!groups.size) start = i;
        block = [];
        groups.set(row.key, block);
      }
    }
    if (block) {
      block.push(row);
      count++;
    }
    end += height(row, i);
  }
  const tree = e.currentTarget;
  armProjectDrag({
    scroll: tree,
    title,
    pointerId: e.pointerId,
    startY: e.clientY,
    threshold: DRAG_THRESHOLD,
    order,
    layout: { headers, end },
    source: key,
    preview: (positions) => {
      if (!positions) return setPreview(null);
      // Let the virtualizer place entire groups, including rows mounted while scrolling.
      // Only a change of slot needs a render. The floating title tracks the pointer directly.
      const ordered = positions.flatMap((p) => groups.get(p.key) ?? []);
      const visible = [...rows.slice(0, start), ...ordered, ...rows.slice(start + count)];
      moveRows(tree, () => setPreview({ rows: visible, source: key }));
    },
    onMove: (before) => move(key, before),
  });
}

/** Give one accessible move the same row transitions as a drag. A reversal owns the remaining transitions. */
function stepProject(button: HTMLButtonElement, source: string, before: string | null) {
  const tree = button.closest<HTMLElement>(".tree-scroll");
  if (!tree) return;
  const step = String(Number(tree.dataset.projectStepping ?? 0) + 1);
  tree.dataset.projectStepping = step;
  moveRows(tree, () => move(source, before));
  const slides = tree.getAnimations({ subtree: true }).filter(isSlide);
  runDetached(
    "project.step",
    Promise.allSettled(slides.map((a) => a.finished)).then(() => {
      if (tree.dataset.projectStepping === step) delete tree.dataset.projectStepping;
    }),
  );
}

/** Screen-reader actions are separate from the visible hover buttons and the context menu. */
export function ProjectMoves({ source, name }: { source: string; name: string }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const searching = useStore((s) => !!s.query.trim());
  if (live || searching) return null;
  const order = projectOrder(snap, source);
  if (order.length < 2) return null;
  return (
    <fieldset aria-label={name} className="sr-only">
      {[-1, 1].map((step) => {
        const before = stepBefore(order, source, step);
        return (
          <button
            key={step}
            type="button"
            tabIndex={-1}
            disabled={before === undefined}
            onClick={(e) => {
              if (before !== undefined) stepProject(e.currentTarget, source, before);
            }}
          >
            {t(step < 0 ? "sidebar.moveUp" : "sidebar.moveDown")}
          </button>
        );
      })}
    </fieldset>
  );
}
