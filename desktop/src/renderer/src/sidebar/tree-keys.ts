import type { KeyboardEvent } from "react";
import { type NavRow, sessionTitle, type Translate } from "../shared";

/*
 * The session list's levels and keys (components §1 “Operations”): how deep each row is, the rows an item spans, and
 * what ↑↓ Home End ← → Return and ⌥↑ ⌥↓ do while the list has the keyboard.
 */

/** Depth in the tree: what ← climbs to, where a moved block ends. */
function levelOf(row: NavRow): number {
  switch (row.kind) {
    case "pins":
    case "domain":
    case "archive":
      return 1;
    case "device":
    case "archived":
      return 2;
    case "group":
      return row.underPins ? 2 : 3;
    case "branch":
      return row.repo.pinned ? 3 : 4;
    case "session":
      return (row.repo.pinned ? 3 : 4) + (row.headed ? 1 : 0);
  }
}

/** The rows an item spans: its own row and every row under it (a branch: its header, if shown, and its sessions). */
export function spanOf(rows: readonly NavRow[], key: string, id: string): [number, number] | null {
  if (key.startsWith("branches/")) {
    let first = -1;
    let last = -1;
    rows.forEach((r, i) => {
      if ((r.kind === "branch" || r.kind === "session") && r.branch.key === id) {
        if (first < 0) first = i;
        last = i;
      }
    });
    return first < 0 ? null : [first, last];
  }
  const head = key === "domains" ? `d:${id}` : key.startsWith("devices/") ? `n:${id}` : key.startsWith("sessions/") ? `s:${id}` : `g:${id}`;
  const first = rows.findIndex((r) => r.key === head);
  const row = rows[first];
  if (!row) return null;
  const level = levelOf(row);
  let last = first;
  while (last + 1 < rows.length && levelOf(rows[last + 1] as NavRow) > level) last++;
  return [first, last];
}

/** The rows a fold reaches: Pinned, a domain, a device, a repository or a worktree with something under it. */
export function foldable(row: NavRow): row is Extract<NavRow, { kind: "pins" | "domain" | "device" | "group" | "branch" }> {
  if (row.kind === "pins" || row.kind === "domain") return true;
  if (row.kind === "device") return row.node.repos.length > 0;
  if (row.kind === "group") return row.repo.branches.length > 0;
  return row.kind === "branch" && row.branch.sessions.length > 0;
}

/** What a row is called when the screen reader says where it moved. */
export function nameOf(row: NavRow, t: Translate): string {
  switch (row.kind) {
    case "domain":
      return row.node.domain.name;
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
  else if (rows[found + 1] && levelOf(rows[found + 1] as NavRow) > levelOf(row)) k.moveTo(found + 1);
}

/** ← folds an open row, and from a row inside one climbs to the row it is under. */
function closeRow(row: NavRow | undefined, k: TreeKeys) {
  const { rows, found, searching } = k;
  if (!row) return;
  if (row.kind === "archive") {
    if (row.open && !searching) k.setArchiveOpen(false);
  } else if (foldable(row) && row.expanded && !searching) k.setExpanded(row.key, false);
  else {
    const level = levelOf(row);
    for (let i = found - 1; i >= 0; i--) {
      if (levelOf(rows[i] as NavRow) < level) return k.moveTo(i);
    }
  }
}
