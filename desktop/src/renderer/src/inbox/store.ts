// The inbox page's state (design/inbox.md): its entries, which part of them shows, and what was just ticked off or put
// off. A mark goes to the entry's own hub at once; for a few seconds its row stays where it was, to be taken back.

import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import type { Attachment } from "../conversation";
import { recordWriteFailure } from "../data/actions";
import type { HubData } from "../data/hub";
import { entriesOf, Marks, markOp } from "../data/inbox";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { INBOX_OPS, useOpsState } from "../data/ops-state";
import { holds, type Matter, type MatterType, type Moved, type Moves, type Tab, UNDO_MS } from "../shared";
import { recordAction } from "../store";
import { moveSample, sampleEntries, watchSample } from "./sample";

/** What was picked and written on a plugin request's card, and where sending it stands. */
export interface Decision {
  readonly file?: Attachment | undefined;
  readonly choices?: Record<string, string | string[]>;
  readonly reason: string;
  readonly busy: boolean;
  readonly error?: unknown;
}

interface InboxState {
  /** The entry whose card is open. */
  readonly approval?: string | undefined;
  /** By entry: a card closed half-way opens again as it was left, until its request is over. */
  readonly decisions: Readonly<Record<string, Decision>>;
  /** Every domain's, in no order. */
  readonly entries: readonly Matter[];
  readonly tab: Tab;
  /** The one type the page is narrowed to; null for all. */
  readonly type: MatterType | null;
  /** The topics that are unfolded. */
  readonly open: readonly string[];
  readonly moves: Moves;
}

export const useInbox = create<InboxState>()(() => ({ entries: live ? [] : sampleEntries(), decisions: {}, tab: "todo", type: null, open: [], moves: {} }));

const EMPTY: Decision = { reason: "", busy: false };

/** Opens an entry's card, or closes the one open. An attempt that came to no answer is not held against the next one. */
export function openDecision(id: string | undefined) {
  useInbox.setState((s) => {
    if (s.approval === id) return s;
    if (id === undefined) return { approval: undefined };
    const { error, file: _file, ...draft } = s.decisions[id] ?? EMPTY;
    return { approval: id, decisions: { ...s.decisions, [id]: error === undefined ? draft : { ...draft, busy: false } } };
  });
}

export function updateDecision(id: string, patch: Partial<Decision>) {
  useInbox.setState((s) => {
    const before = s.decisions[id];
    return before ? { decisions: { ...s.decisions, [id]: { ...before, ...patch } } } : s;
  });
}

/** A request that is over takes its card and what was written on it along. */
function settle(s: InboxState, entries: readonly Matter[]): Pick<InboxState, "approval" | "decisions"> {
  const over = (id: string) => s.entries.some((entry) => entry.id === id) && !entries.some((entry) => entry.id === id);
  return {
    approval: s.approval !== undefined && over(s.approval) ? undefined : s.approval,
    decisions: Object.fromEntries(Object.entries(s.decisions).filter(([id]) => !over(id))),
  };
}

if (!live) watchSample((entries) => useInbox.setState((s) => ({ entries, ...settle(s, entries) })));

const same = (a: readonly Matter[], b: readonly Matter[]) => a.length === b.length && a.every((entry, i) => entry === b[i]);

/** The hubs' entries now. Every session's news comes through here too: only what changed is set. */
export function showInbox(hub: HubData): void {
  const entries = entriesOf(hub);
  useInbox.setState((s) => {
    const left = Object.entries(s.moves).filter(([, moved]) => holds(entries, moved));
    if (same(s.entries, entries) && left.length === Object.keys(s.moves).length) return s;
    return { entries, moves: Object.fromEntries(left), ...settle(s, entries) };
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

const marks = new Marks();

/** Shows the move at once and sends it. One that comes too late (the entry changed, or is over) leaves it as the hub has it. */
function move(moved: Moved, to: Moved["to"], card?: { readonly of: Matter; readonly through: string }, question?: { session: string; refused: () => void }): void {
  const { entry } = moved;
  const { id } = entry;
  useInbox.setState((s) => ({ moves: { ...s.moves, [id]: moved } }));
  const expire = () =>
    setTimeout(() => {
      forget(id, moved);
      if (!useInbox.getState().moves[id]) marks.forget(id);
    }, UNDO_MS);
  if (!question || !live) expire();
  const errorKey = question?.session ?? INBOX_OPS;
  useOpsState.getState().clearError(errorKey);
  recordAction({ action: markOp(to), entry: card?.of.id ?? id, ...(card && { through: card.through }) });
  if (!live) return moveSample(card?.of ?? entry, to, card?.through);
  const settled = marks
    .send(live, id, card?.of ?? entry, to, card?.through)
    // What a card showed is back as an entry of its own: that one is the row now.
    .then((marked) => {
      if (marked.id !== id && moved.back) forget(id, moved);
      if (question) expire();
    })
    .catch((error: unknown) => {
      if (question && useInbox.getState().moves[id] === moved) question.refused();
      forget(id, moved);
      if (question) marks.forget(id);
      if (error instanceof CoveError && error.name === "conflict") return;
      recordWriteFailure(errorKey, { hubId: entry.domain, op: `_cove/${markOp(to)}`, error });
    });
  runDetached("inbox.move", settled);
}

/** Ticks an entry off, puts it off, or takes one that was put off back among the others. */
export const moveEntry = (entry: Matter, to: Moved["to"]) => move({ entry, to }, to);

/** Same optimistic move as the list, with failure shown in the conversation that initiated it. */
export function moveQuestion(entry: Matter, to: "done" | "later", refused: () => void) {
  if (entry.session) move({ entry, to }, to, undefined, { session: entry.session, refused });
}

/** What an event's card showed of its entry, from the latest event it had. */
export interface Glimpse {
  readonly through: string;
  readonly title: string;
  readonly at: string;
  readonly count: number;
}

/** From its card, only what that showed: where more came since, that stays on the row, and what was shown leaves as a row of its own. */
export function moveShown(entry: Matter, to: Moved["to"], { through, title, at, count }: Glimpse): void {
  if (to === "open") return moveEntry(entry, to);
  const shown = entry.request === through || !entry.event ? entry : { ...entry, id: `${entry.id}/${through}`, request: through, title, at, event: { ...entry.event, count } };
  move({ entry: shown, to }, to, { of: entry, through });
}

/** Takes a move back while its row is still there. */
export function undo(id: string): void {
  const moved = useInbox.getState().moves[id];
  if (moved) move({ ...moved, back: true }, moved.entry.state);
}

export function backFromFile() {
  const { approval, decisions } = useInbox.getState();
  if (!approval || !decisions[approval]?.file) return false;
  updateDecision(approval, { file: undefined });
  return true;
}
