/**
 * Pages of the timeline as clients get them: from a projection page,
 * filtered (`sync.filter@1`) and folded (`history.fold@1`), with the token
 * for the next older page.
 */
import {
  type Cursor,
  type Event,
  type EventEnvelope,
  type HistoryResult,
  type Interaction,
  type Item,
  interactionOpen,
  type KnownEvent,
  type Path,
  type PendingInput,
  type ResetReason,
  type Session,
  type SessionSnapshot,
  type SessionStatus,
  type SessionSummary,
  type SubscribeFilter,
  type Turn,
  type TurnFold,
  type TurnResult,
  utf8Encode,
} from "@agent-bridge/protocol";

import type { TurnPage } from "./types.js";

/**
 * Why a client asking from `after` cannot replay: another epoch, a cursor
 * ahead of the timeline, lost events (below `lostSeq`), or too old (more
 * than `replayMax` behind). `undefined` means a replay can serve it.
 * `rewound` says the new epoch came from a rewind (the bridge knows).
 */
export function resetReasonFor(
  after: Cursor,
  now: { readonly epoch: number; readonly seq: number },
  options: { readonly lostSeq?: number; readonly replayMax: number; readonly rewound?: boolean },
): ResetReason | undefined {
  if (after.epoch !== now.epoch) return options.rewound ? "rewound" : "epoch_changed";
  if (after.seq > now.seq) return "cursor_ahead";
  if (options.lostSeq !== undefined && after.seq < options.lostSeq) return "gap";
  if (now.seq - after.seq > options.replayMax) return "cursor_expired";
  return undefined;
}

/** Newest `last_activity_at` first, then by id (descending): the order a store's summary table pages them in. */
export function compareSummaries(a: SessionSummary, b: SessionSummary): number {
  if (a.last_activity_at !== b.last_activity_at) return a.last_activity_at < b.last_activity_at ? 1 : -1;
  return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
}

/** The events that continue a replay from `after` up to `to`, in order; a hole stops it. */
export function replayEvents(events: readonly EventEnvelope[], epoch: number, after: number, to: number): EventEnvelope[] {
  let last = after;
  const missed: EventEnvelope[] = [];
  for (const envelope of events) {
    if (envelope.epoch !== epoch || envelope.seq !== last + 1 || envelope.seq > to) continue;
    missed.push(envelope);
    last = envelope.seq;
  }
  return missed;
}

/**
 * A page token: the epoch and the `pos` the next page starts below; with
 * `itemBefore`, the page goes on inside the turn just below `beforePos`
 * (a turn too large for one page), with its items below that `pos`.
 */
export function pageToken(epoch: number, beforePos: number, itemBefore?: number): string {
  return itemBefore === undefined ? `${epoch}.${beforePos}` : `${epoch}.${beforePos}.${itemBefore}`;
}

/** Reads a page token; `undefined` when malformed. */
export function parsePageToken(token: string): { epoch: number; beforePos: number; itemBefore?: number } | undefined {
  const m = /^([1-9][0-9]*)\.([0-9]+)(?:\.([0-9]+))?$/.exec(token);
  if (!m) return undefined;
  const epoch = Number(m[1]);
  const beforePos = Number(m[2]);
  const itemBefore = m[3] === undefined ? undefined : Number(m[3]);
  if (!Number.isSafeInteger(epoch) || !Number.isSafeInteger(beforePos) || (itemBefore !== undefined && !Number.isSafeInteger(itemBefore))) return undefined;
  return itemBefore === undefined ? { epoch, beforePos } : { epoch, beforePos, itemBefore };
}

/** Bytes of a value as JSON. */
export function jsonBytes(value: unknown): number {
  return utf8Encode(JSON.stringify(value)).length;
}

/**
 * Cuts a page (turns newest last) to at most `maxBytes` of JSON: whole turns
 * from the newest back while they fit, at least one turn; a turn that alone
 * is too large is cut by bytes, newest items first (at least one item, its
 * interactions with the first part). `next` says where the following page
 * starts: below a turn, or inside the turn that was cut.
 */
export function fitPage<T extends { readonly turns: readonly Turn[]; readonly items: readonly Item[]; readonly interactions: readonly Interaction[] }>(
  page: T,
  maxBytes: number,
): { turns: Turn[]; items: Item[]; interactions: Interaction[]; cut: boolean; next?: { beforePos: number; itemBefore?: number } } {
  const newestFirst = [...page.turns].sort((a, b) => b.pos - a.pos);
  const turns: Turn[] = [];
  const items: Item[] = [];
  const interactions: Interaction[] = [];
  let used = 2 + jsonBytes({ turns: [], items: [], interactions: [], has_more_before: true, before: "0000000000.0000000000.0000000000" });
  for (const turn of newestFirst) {
    const own = page.items.filter((i) => i.turn === turn.id).sort((a, b) => b.pos - a.pos);
    const asked = page.interactions.filter((i) => i.turn === turn.id);
    const cost = jsonBytes(turn) + own.reduce((n, i) => n + jsonBytes(i) + 1, 0) + asked.reduce((n, i) => n + jsonBytes(i) + 1, 0) + 1;
    if (used + cost <= maxBytes) {
      used += cost;
      turns.push(turn);
      items.push(...own);
      interactions.push(...asked);
      continue;
    }
    if (turns.length > 0) {
      const next = { beforePos: turns.at(-1)!.pos };
      return { ...ordered(turns, items, interactions), cut: true, next };
    }
    // One turn larger than a page: its newest items that fit; the rest on the next pages.
    used += jsonBytes(turn) + 1 + asked.reduce((n, i) => n + jsonBytes(i) + 1, 0);
    turns.push(turn);
    interactions.push(...asked);
    let taken = 0;
    for (const item of own) {
      const size = jsonBytes(item) + 1;
      if (taken > 0 && used + size > maxBytes) break;
      used += size;
      items.push(item);
      taken++;
    }
    const next = taken === own.length ? { beforePos: turn.pos } : { beforePos: turn.pos + 1, itemBefore: items.at(-1)!.pos };
    return { ...ordered(turns, items, interactions), cut: true, next };
  }
  return { ...ordered(turns, items, interactions), cut: false };
}

function ordered(turns: Turn[], items: Item[], interactions: Interaction[]): { turns: Turn[]; items: Item[]; interactions: Interaction[] } {
  return { turns: turns.sort((a, b) => a.pos - b.pos), items: items.sort((a, b) => a.pos - b.pos), interactions };
}

/** Whether a subscription leaves this item out. */
export function filteredOut(item: Item, filter: SubscribeFilter | undefined): boolean {
  if (!filter) return false;
  if (filter.exclude_item_types?.includes(item.body.type)) return true;
  if (filter.exclude_hidden && item.hidden) return true;
  if (filter.exclude_subagent_items && (item.actor.kind === "subagent" || item.parent !== undefined)) return true;
  const body = item.body as { type: string; kind?: unknown };
  if (body.type === "tool_call" && typeof body.kind === "string" && filter.exclude_tool_kinds?.includes(body.kind)) return true;
  return false;
}

/**
 * The event a filtered subscription gets instead: itself, or a `filtered`
 * placeholder. `known` is the event as one this version knows, already
 * parsed by the caller; `undefined` for one it does not know.
 */
export function filterEvent(event: Event, known: KnownEvent | undefined, filter: SubscribeFilter | undefined): Event {
  if (!filter || !known || (known.type !== "item_added" && known.type !== "item_updated")) return event;
  return filteredOut(known.item, filter) ? { type: "filtered", event_type: known.type, item: known.item.id } : event;
}

/** Async messages remain visible independently of the final reply. */
function topLevelMessage(item: Item) {
  return item.body.type === "agent_message" && !item.parent && item.actor.kind !== "subagent" ? item.body : undefined;
}

export function foldTurn(turn: Turn, items: readonly Item[]): { kept: Item[]; fold: TurnFold } {
  const lastAnswer = [...items].reverse().find((item) => {
    const message = topLevelMessage(item);
    return message && message.delivery !== "async" && message.phase !== "commentary";
  });
  const kept: Item[] = [];
  const toolCounts: Record<string, number> = {};
  const toolNames: string[] = [];
  const changed = new Map<string, Path>();
  let errors = 0;
  let reasoning = false;
  for (const item of items) {
    const body = item.body as Record<string, unknown>;
    if (item.body.type === "user_message" || item.body.type === "interaction" || topLevelMessage(item)?.delivery === "async" || item === lastAnswer) {
      kept.push(item);
      continue;
    }
    if (body.type === "tool_call") {
      const kind = typeof body.kind === "string" ? body.kind : "other";
      toolCounts[kind] = (toolCounts[kind] ?? 0) + 1;
      if (typeof body.name === "string" && !toolNames.includes(body.name) && toolNames.length < 10) toolNames.push(body.name);
      if (body.status === "failed") errors++;
      for (const block of Array.isArray(body.content) ? (body.content as Record<string, unknown>[]) : []) {
        const path = block.path as Path | undefined;
        if (block.type === "diff" && path && typeof path.path === "string") changed.set(path.path, path);
      }
    }
    if (body.type === "error") errors++;
    if (body.type === "reasoning") reasoning = true;
  }
  const fold: TurnFold = { turn: turn.id, hidden_items: items.length - kept.length, tool_counts: toolCounts };
  if (toolNames.length > 0) fold.tool_names = toolNames;
  if (changed.size > 0) fold.changed_files = [...changed.values()];
  if (errors > 0) fold.errors = errors;
  if (reasoning) fold.reasoning = true;
  return { kept, fold };
}

/** A page for a client: filtered and, when asked, folded (running turns are never folded). */
export function shapePage(
  page: { readonly turns: readonly Turn[]; readonly items: readonly Item[]; readonly interactions: readonly Interaction[] },
  options: { readonly filter?: SubscribeFilter; readonly fold?: boolean },
): { turns: Turn[]; items: Item[]; interactions: Interaction[]; folds?: TurnFold[] } {
  const turns = [...page.turns].sort((a, b) => a.pos - b.pos);
  const visible = page.items.filter((i) => !filteredOut(i, options.filter)).sort((a, b) => a.pos - b.pos);
  if (!options.fold) return { turns, items: visible, interactions: [...page.interactions] };
  const items: Item[] = [];
  const folds: TurnFold[] = [];
  for (const turn of turns) {
    const own = visible.filter((i) => i.turn === turn.id);
    if (turn.status === "running") {
      items.push(...own);
      continue;
    }
    const { kept, fold } = foldTurn(turn, own);
    items.push(...kept);
    if (fold.hidden_items > 0) folds.push(fold);
  }
  const loose = visible.filter((i) => !turns.some((t) => t.id === i.turn));
  items.push(...loose);
  items.sort((a, b) => a.pos - b.pos);
  return { turns, items, interactions: [...page.interactions], ...(folds.length > 0 ? { folds } : {}) };
}

/** Interactions of a snapshot: those of the loaded turns, plus every open one. */
export function snapshotInteractions(page: readonly Interaction[], open: readonly Interaction[]): Interaction[] {
  const out = new Map<string, Interaction>();
  for (const i of page) out.set(i.id, i);
  for (const i of open) {
    const known = out.get(i.id);
    if (!known || known.rev < i.rev) out.set(i.id, i);
  }
  return [...out.values()].filter((i) => interactionOpen(i.state) || page.some((p) => p.id === i.id));
}

/** What a snapshot is made of besides its projection page. */
export interface SnapshotParts {
  /** The whole session object. */
  readonly session: Session;
  /** Where the snapshot stands. */
  readonly cursor: Cursor;
  /** Interactions still waiting for an answer, wherever they are. */
  readonly open: readonly Interaction[];
  /** Pending inputs that are not over. */
  readonly inputs: readonly PendingInput[];
  /** The latest transient status, for a client that declared `session.status@1`. */
  readonly status?: SessionStatus;
  readonly filter?: SubscribeFilter;
  readonly fold?: boolean;
  /** With an empty page: the `pos` older turns start below (all of them, when the window held none). */
  readonly emptyBefore?: number;
  /** Most bytes of JSON for the turns, items and interactions, the open ones included. */
  readonly maxBytes: number;
}

/**
 * A snapshot from the latest turns of the projection (5.2): filtered and
 * folded as asked, cut to `maxBytes` as a history page is, with every open
 * interaction and pending input, and the token for what comes before it.
 */
export function snapshotFromPage(page: TurnPage, parts: SnapshotParts): SessionSnapshot {
  const { interactions, ...window } = fitShaped(shapePage(page, { ...(parts.filter ? { filter: parts.filter } : {}), fold: parts.fold === true }), {
    epoch: parts.cursor.epoch,
    // Every open interaction is in the snapshot, also of a turn that is cut away: its room is kept first.
    maxBytes: parts.maxBytes - jsonBytes(parts.open),
    older: page.has_more_before,
    ...(parts.emptyBefore === undefined ? {} : { emptyBefore: parts.emptyBefore }),
  });
  return {
    session: parts.session,
    cursor: parts.cursor,
    ...window,
    interactions: snapshotInteractions(interactions, parts.open),
    inputs: [...parts.inputs],
    ...(parts.status ? { status: parts.status } : {}),
  };
}

/**
 * A shaped page cut to `maxBytes` of JSON, its folds included, with the token
 * for what comes before it. `older`: the store has older turns, which start
 * below `emptyBefore` when the page holds none.
 */
function fitShaped(shaped: ReturnType<typeof shapePage>, options: { readonly epoch: number; readonly maxBytes: number; readonly older: boolean; readonly emptyBefore?: number }): HistoryResult {
  const folds = shaped.folds ? jsonBytes(shaped.folds) : 0;
  const fitted = fitPage(shaped, Math.max(1, options.maxBytes - folds - 256));
  const oldest = fitted.turns.reduce((min, t) => Math.min(min, t.pos), options.emptyBefore ?? Number.POSITIVE_INFINITY);
  const more = fitted.cut || options.older;
  const next = fitted.next ?? (more && Number.isFinite(oldest) ? { beforePos: oldest } : undefined);
  const kept = new Set(fitted.turns.map((t) => t.id));
  const keptFolds = shaped.folds?.filter((f) => kept.has(f.turn));
  return {
    turns: fitted.turns,
    items: fitted.items,
    interactions: fitted.interactions,
    has_more_before: more,
    ...(more && next ? { before: pageToken(options.epoch, next.beforePos, next.itemBefore) } : {}),
    ...(keptFolds && keptFolds.length > 0 ? { folds: keptFolds } : {}),
  };
}

/**
 * A history page (5.3) from a projection page: whole turns, at most
 * `maxBytes` of JSON. A turn too large for that is cut by bytes into several
 * pages, the token pointing inside it; `itemBefore` goes on inside the
 * turn a token pointed into.
 */
export function historyFromPage(
  page: TurnPage,
  options: { readonly epoch: number; readonly maxBytes: number; readonly itemBefore?: number; readonly filter?: SubscribeFilter; readonly fold?: boolean },
): HistoryResult {
  let source = page;
  if (options.itemBefore !== undefined) {
    // Going on inside a turn that was cut: its newest turn holds only the items not sent yet; its interactions went with its first part.
    const cut = page.turns.reduce<Turn | undefined>((newest, t) => (newest === undefined || t.pos > newest.pos ? t : newest), undefined);
    const itemBefore = options.itemBefore;
    source = cut ? { ...page, items: page.items.filter((i) => i.turn !== cut.id || i.pos < itemBefore), interactions: page.interactions.filter((i) => i.turn !== cut.id) } : page;
  }
  const shaped = shapePage(source, { ...(options.filter ? { filter: options.filter } : {}), fold: options.fold === true });
  return fitShaped(shaped, { epoch: options.epoch, maxBytes: options.maxBytes, older: page.has_more_before });
}

/** One turn in full from a projection page read at its position (`session/turn`); `undefined` when the page lacks it. */
export function turnFromPage(page: TurnPage, turnId: string): TurnResult | undefined {
  const turn = page.turns.find((t) => t.id === turnId);
  if (!turn) return undefined;
  return { turn, items: page.items.filter((i) => i.turn === turn.id).sort((a, b) => a.pos - b.pos), interactions: page.interactions.filter((i) => i.turn === turn.id) };
}
