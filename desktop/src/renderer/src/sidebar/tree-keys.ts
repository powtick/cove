import type { KeyboardEvent } from "react";
import { type NavRow, sessionTitle, type Translate } from "../shared";

/*
 * The session list's keys (components §1 “Operations”): the rows an item spans, which rows fold, and what ↑↓ Home End ← → Return and ⌥↑ ⌥↓ do while the list has the keyboard.
 */

/** The rows an item spans: its own row and every row under it (a branch: its header, if shown, and its sessions). */
export function spanOf(rows: readonly NavRow[], key: string, id: string): [number, number] | null {
  if (key.startsWith("branches/")) return branchSpan(rows, id);
  const head = key === "devices" ? `n:${id}` : key.startsWith("sessions/") ? `s:${id}` : `g:${id}`;
  const first = rows.findIndex((r) => r.key === head);
  const row = rows[first];
  if (!row) return null;
  let last = first;
  while ((rows[last + 1]?.level ?? 0) > row.level) last++;
  return [first, last];
}

/** A session listed where it works, in branch `id`: not under another, not among the ones in topics. */
const ownIn = (row: NavRow, id: string) => row.kind === "session" && row.depth === 0 && !row.topic && row.branch.key === id;

function branchSpan(rows: readonly NavRow[], id: string): [number, number] | null {
  const first = rows.findIndex((r) => (r.kind === "branch" && r.branch.key === id) || ownIn(r, id));
  if (first < 0) return null;
  let last = first;
  for (let next = rows[last + 1]; next && (ownIn(next, id) || (next.kind === "session" && next.depth > 0)); next = rows[last + 1]) last++;
  return [first, last];
}

type Foldable = Extract<NavRow, { expanded: boolean }>;

/** The rows a fold reaches: whatever has rows under it to show or hide. */
export function foldable(row: NavRow): row is Foldable {
  switch (row.kind) {
    case "pins":
    case "topics":
      return true;
    case "device":
      return row.node.repos.length > 0;
    case "group":
      return row.repo.branches.length > 0;
    case "branch":
      return row.branch.sessions.length > 0;
    case "session":
      return row.kids > 0;
    default:
      return false;
  }
}

/** What a row is called when the screen reader says where it moved. */
export function nameOf(row: NavRow, t: Translate): string {
  switch (row.kind) {
    case "device":
      return row.node.machine.name;
    case "group":
      return row.group.repo;
    case "branch":
      return row.branch.worktree.branch;
    case "session":
      return sessionTitle(row.node.session, t);
    default:
      return "";
  }
}

/** What the keyboard needs to know about the list: its rows, the ones that take the cursor, and where the cursor is. */
export interface TreeKeys {
  rows: NavRow[];
  /** The indexes of the rows the cursor stops on. */
  stops: number[];
  /** The cursor's row, or -1 when its row is gone. */
  found: number;
  /** Where to move from: the cursor's row, or the place its row had. */
  at: number;
  cursor: string | null;
  searching: boolean;
  moveTo: (index: number | undefined) => void;
  activate: (row: NavRow) => void;
  setExpanded: (key: string, open: boolean) => void;
  setArchiveOpen: (open: boolean) => void;
  step: (row: NavRow, by: number) => void;
}

/** The tree's own keys; only while the tree itself has the focus (a row never takes it). */
export function treeKeys(e: KeyboardEvent<HTMLDivElement>, k: TreeKeys) {
  if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey) return;
  const row = k.found >= 0 ? k.rows[k.found] : undefined;
  if (e.altKey) {
    if (row && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      k.step(row, e.key === "ArrowUp" ? -1 : 1);
      e.preventDefault();
    }
    return;
  }
  if (moveKeys(e.key, k)) {
    e.preventDefault();
    return;
  }
  if (e.key === "Enter") {
    if (row) k.activate(row);
    e.preventDefault();
  } else if (e.key === "ArrowRight") {
    openRow(row, k);
    e.preventDefault();
  } else if (e.key === "ArrowLeft") {
    closeRow(row, k);
    e.preventDefault();
  }
}

/** ↑↓ Home End between the rows that take the cursor; ↑ from the first row goes up into the search field. */
function moveKeys(key: string, k: TreeKeys): boolean {
  const { stops, found, at } = k;
  const next = () => stops.find((i) => i > at) ?? (found < 0 ? stops.at(-1) : undefined);
  const prev = () => stops.findLast((i) => i < at) ?? (found < 0 ? stops[0] : undefined);
  if (key === "ArrowDown") k.moveTo(found < 0 && k.cursor === null ? stops[0] : next());
  else if (key === "ArrowUp") {
    if (found >= 0 && found === stops[0]) document.getElementById("search-input")?.focus();
    else k.moveTo(prev());
  } else if (key === "Home") k.moveTo(stops[0]);
  else if (key === "End") k.moveTo(stops.at(-1));
  else return false;
  return true;
}

/** → unfolds a folded row, and on an open one steps into it. */
function openRow(row: NavRow | undefined, k: TreeKeys) {
  const { rows, found } = k;
  if (!row) return;
  if (row.kind === "archive") {
    if (!row.open) k.setArchiveOpen(true);
    else if (rows[found + 1]?.kind === "archived") k.moveTo(found + 1);
  } else if (foldable(row) && !row.expanded && !k.searching) k.setExpanded(row.key, true);
  // An open row: into its first row.
  else if ((rows[found + 1]?.level ?? 0) > row.level) k.moveTo(found + 1);
}

/** ← folds an open row, and from a row inside one climbs to the row it is under. */
function closeRow(row: NavRow | undefined, k: TreeKeys) {
  const { rows, found, searching } = k;
  if (!row) return;
  if (row.kind === "archive") {
    if (row.open && !searching) k.setArchiveOpen(false);
  } else if (foldable(row) && row.expanded && !searching) k.setExpanded(row.key, false);
  else {
    const above = rows.slice(0, found).findLastIndex((r) => r.level < row.level);
    if (above >= 0) k.moveTo(above);
  }
}
