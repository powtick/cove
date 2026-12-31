// The inbox page's state (design/inbox.md): its entries, which part of them shows, and what was just ticked off or put
// off. A mark goes to the entry's own hub at once; for a few seconds its row stays where it was, to be taken back.

import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { recordWriteFailure } from "../data/actions";
import type { HubData } from "../data/hub";
import { entriesOf, markOp, moveEntryOp } from "../data/inbox";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { INBOX_OPS, useOpsState } from "../data/ops-state";
import { holds, type Matter, type MatterType, type Moved, type Moves, type Tab, UNDO_MS } from "../shared";
import { recordAction } from "../store";
import { moveSample, sampleEntries, watchSample } from "./sample";

export interface Decision {
  readonly id: string;
  readonly choices?: Record<string, string | string[]>;
  readonly reason: string;
  readonly busy: boolean;
  readonly error?: unknown;
}

interface InboxState {
  readonly approval?: Decision | undefined;
  /** Every domain's, in no order. */
  readonly entries: readonly Matter[];
  readonly tab: Tab;
  /** The one type the page is narrowed to; null for all. */
  readonly type: MatterType | null;
  /** The topics that are unfolded. */
  readonly open: readonly string[];
  readonly moves: Moves;
}

export const useInbox = create<InboxState>()(() => ({ entries: live ? [] : sampleEntries(), tab: "todo", type: null, open: [], moves: {} }));

/** The drawer can remount when a window switches to one column. Keep its draft with the request. */
export function openDecision(id: string | undefined) {
  useInbox.setState((s) => (s.approval?.id === id ? s : { approval: id ? { id, reason: "", busy: false } : undefined }));
}

export function updateDecision(id: string, patch: Partial<Omit<Decision, "id">>) {
  useInbox.setState((s) => (s.approval?.id === id ? { approval: { ...s.approval, ...patch } } : s));
}

if (!live) watchSample((entries) => useInbox.setState({ entries }));

const same = (a: readonly Matter[], b: readonly Matter[]) => a.length === b.length && a.every((entry, i) => entry === b[i]);

/** The hubs' entries now. Every session's news comes through here too: only what changed is set. */
export function showInbox(hub: HubData): void {
  const entries = entriesOf(hub);
  useInbox.setState((s) => {
    const left = Object.entries(s.moves).filter(([, moved]) => holds(entries, moved));
    if (same(s.entries, entries) && left.length === Object.keys(s.moves).length) return s;
    const id = s.approval?.id;
    const closed = id && s.entries.some((item) => item.id === id) && !entries.some((item) => item.id === id);
    return { entries, moves: Object.fromEntries(left), ...(closed && { approval: undefined }) };
  });
}

export const showTab = (tab: Tab) => useInbox.setState({ tab });
export const showType = (type: MatterType | null) => useInbox.setState({ type });
export const foldTopic = (id: string) => useInbox.setState((s) => ({ open: s.open.includes(id) ? s.open.filter((x) => x !== id) : [...s.open, id] }));

function forget(id: string, moved: Moved): void {
  useInbox.setState((s) => {
    if (s.moves[id] !== moved) return s;
    const { [id]: _over, ...moves } = s.moves;
    return { moves };
  });
}

/** The version each entry has after the last mark sent for it. */
const sent = new Map<string, Promise<number>>();

/** Shows the move at once and sends it. One that comes too late (the entry changed, or is over) leaves it as the hub has it. */
function move(moved: Moved, to: Moved["to"]): void {
  const { entry } = moved;
  const { id } = entry;
  useInbox.setState((s) => ({ moves: { ...s.moves, [id]: moved } }));
  setTimeout(() => forget(id, moved), UNDO_MS);
  useOpsState.getState().clearError(INBOX_OPS);
  recordAction({ action: markOp(to), entry: id });
  if (!live) return moveSample(entry, to);
  const runtime = live;
  const before = sent.get(id);
  const run = Promise.resolve(before)
    .catch(() => undefined)
    .then((version) => moveEntryOp(runtime, id, Math.max(entry.version, version ?? 0), to));
  sent.set(id, run);
  const settled = run
    .then(() => undefined)
    .catch((error: unknown) => {
      forget(id, moved);
      if (error instanceof CoveError && error.name === "conflict") return;
      recordWriteFailure(INBOX_OPS, { hubId: entry.domain, op: `_cove/${markOp(to)}`, error });
    })
    .finally(() => {
      if (sent.get(id) === run) sent.delete(id);
    });
  runDetached("inbox.move", settled);
}

/** Ticks an entry off, puts it off, or takes one that was put off back among the others. */
export const moveEntry = (entry: Matter, to: Moved["to"]) => move({ entry, to }, to);

/** Takes a move back while its row is still there. */
export function undo(id: string): void {
  const moved = useInbox.getState().moves[id];
  if (moved) move({ ...moved, back: true }, moved.entry.state);
}
