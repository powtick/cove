// The inbox on the running hub (docs/architecture/inbox.md): reads the sessions' events behind a cursor of its own,
// takes in how scheduled tasks ended, and lets the person put entries off or tick them off.
import type { EventEnvelope } from "@agent-bridge/protocol";

import type { OpParams, OpResult } from "../../../ops/index.js";
import { pageToken, readPageToken } from "../../../ops/page-token.js";
import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { CLEANUP_BATCH, CLEANUP_INTERVAL_MS, INBOX_KEEP_DAYS, PAGE_DEFAULT_LIMIT } from "../../../shared/constants.js";
import { priorToPage } from "../../db/abp-store/background.js";
import {
  advance,
  closeSeenEnds,
  closeShownEnds,
  deleteOldEntries,
  type EntryState,
  entriesFor,
  entryViews,
  listEntries,
  listedOf,
  markEntry,
  type ReadSession,
  writeEntries,
} from "../../db/repos/inbox.js";
import { letterDelivery } from "../../db/repos/letter.js";
import type { Notice } from "../../db/repos/notification-model.js";
import { markEventCard } from "../../db/repos/plugin-inbox.js";
import type { Handled } from "../../handlers/context.js";
import type { JobOutcome } from "../../jobs/runner.js";
import { PageTurns } from "../../notices/ends.js";
import { noticesInOrder } from "../../notices/page.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import type { Presence } from "../../presence.js";
import type { SessionReader } from "../../sessions/follower.js";
import { askedKey, endKey, fold, type Step, stepsOf } from "./fold.js";

const DAY_MS = 86_400_000;

export interface InboxDeps {
  eventChanged?: (ids: readonly string[]) => Promise<void>;
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly domain: string;
  readonly presence: Presence;
  /** These entries are different now, or no longer listed. */
  readonly changed: (ids: readonly string[]) => Promise<void>;
}

/** A scheduled task's run that tells its own end (schedules/service.ts). */
export interface RunEnd {
  readonly task: string;
  readonly run: string;
  readonly session?: string | undefined;
  readonly ok: boolean;
  readonly reason?: string | undefined;
  readonly preview?: string | undefined;
  readonly at: string;
}

type MarkOp = "inbox/done" | "inbox/later" | "inbox/restore";
const MARKS = { "inbox/done": "done", "inbox/later": "later", "inbox/restore": "open" } as const satisfies Record<MarkOp, EntryState>;

export const isListed = ({ state }: { readonly state: string }): boolean => state === "open" || state === "later";

export class Inbox {
  constructor(private readonly deps: InboxDeps) {}

  get reader(): SessionReader {
    return { name: "inbox", waitsForSummary: true, page: (session, epoch, seq, events) => this.#page(session, epoch, seq, events) };
  }

  async #page(session: string, epoch: number, seq: number, events: readonly EventEnvelope[]): Promise<void> {
    const { db, domain } = this.deps;
    const prior = await priorToPage(db, session, epoch, events);
    const notices = [...noticesInOrder(domain, events, prior)];
    const turns = new PageTurns({ domain, session, epoch }, events);
    const changed = await db.transaction(async (tx) => {
      const about = await advance(tx, session, epoch, seq);
      if (!about) return [];
      const steps = inOrder(events, notices);
      // An answer can come after the end of its turn.
      for (const notice of await turns.answeredLate(tx, new Map())) steps.push({ kind: "notice", notice });
      return steps.length === 0 ? [] : this.#take(tx, session, steps, { about, turns });
    });
    if (changed.length > 0) await this.deps.changed(changed);
  }

  async #take(tx: SqlRunner, session: string, steps: Step[], { about, turns }: { readonly about: ReadSession; readonly turns: PageTurns }): Promise<string[]> {
    const { clock, newId, presence } = this.deps;
    const ends = steps.flatMap((step) => (step.kind === "notice" && step.notice.kind === "done" ? [step.notice] : []));
    await turns.quoteReplies(tx, ends, new Map());
    const told = new Map([...(await turns.tellings(tx, ends, about.main))].map(([key, telling]) => [key, telling.inbox]));
    const seen = (at: string) => presence.viewing(session) || (about.seen_at !== undefined && about.seen_at >= at);
    const before = await entriesFor(tx, keysOf(session, steps), session);
    // A page can introduce a question and deliver an earlier queued input together.
    if (steps.some((step) => step.kind === "asked") || [...before.values()].some((e) => isListed(e) && e.interaction_kind === "question" && !e.waits)) {
      for (const [i, step] of steps.entries()) {
        if (step.kind === "moved" && step.person && !step.targeted && step.input) {
          steps[i] = { ...step, sentAt: await messageSentAt(tx, session, step) };
        }
      }
    }
    const entries = fold(before, steps, { session, told, seen, since: about.since });
    return writeEntries(tx, entries, newId, clock.now());
  }

  /** What waits right now in a session the inbox has not read before. */
  async fill(tx: SqlRunner, session: string, steps: readonly Step[]): Promise<void> {
    const entries = fold(new Map(), steps, { session, told: new Map(), seen: () => false, since: undefined });
    await writeEntries(tx, entries, this.deps.newId, this.deps.clock.now());
  }

  /** Told again when its answer came late: that fills it in, and does not bring it back. */
  async taskRun(run: RunEnd): Promise<void> {
    const { db, newId, clock } = this.deps;
    const key = `run/${run.run}`;
    const changed = await db.transaction(async (tx) => {
      const old = (await entriesFor(tx, [key])).get(key);
      if (old && (run.preview === undefined || run.preview === old.preview)) return [];
      const { task, session, reason, preview, at } = run;
      const entry = { key, kind: run.ok ? ("done" as const) : ("error" as const), session, task, request: run.run, occurrence: at, revision: 1, waits: false, reason, preview, event_at: at };
      return writeEntries(tx, [{ ...entry, state: old?.state ?? "open" }], newId, clock.now());
    });
    if (changed.length > 0) await this.deps.changed(changed);
  }

  /** The person looked at it: how it ended is read, and goes. Its other entries stay, and look like it. */
  async looked(of: { readonly session: string } | { readonly task: string }): Promise<void> {
    const { db, clock, changed } = this.deps;
    const ids = await listedOf(db, of);
    if (ids.length === 0) return;
    if ("session" in of) await closeSeenEnds(db, clock.now(), of.session);
    await changed(ids);
  }

  /** These sessions are in front of the person, whichever way they came there. */
  async attended(sessions: readonly string[]): Promise<void> {
    const ids = sessions.length === 0 ? [] : await closeShownEnds(this.deps.db, this.deps.clock.now(), sessions);
    if (ids.length > 0) await this.deps.changed(ids);
  }

  async list(p: OpParams<"inbox/list">): Promise<Outcome<Omit<OpResult<"inbox/list">, "cursor">>> {
    const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
    const after = p.after === undefined ? undefined : readPageToken(p.after, 2);
    const [at, id] = after ?? [];
    if (p.after !== undefined && (at === undefined || id === undefined || Number.isNaN(Date.parse(at)))) return refuse("invalid_params");
    const items = await listEntries(this.deps.db, at === undefined || id === undefined ? undefined : [at, id], limit + 1);
    const shown = items.slice(0, limit);
    const last = shown.at(-1);
    return ok({ items: shown, ...(items.length > limit && last && { next: pageToken([last.at, last.id]) }) });
  }

  /** Rows use optimistic versions. A plugin card names the last member the person saw. */
  async mark(op: MarkOp, p: OpParams<MarkOp>): Promise<Outcome<Handled<OpResult<"inbox/done">>>> {
    const { db, clock, newId } = this.deps;
    const state = MARKS[op];
    const through = "through" in p ? p.through : undefined;
    if ((through === undefined) === (p.version === undefined) || (through && state === "open")) return refuse("invalid_params");
    const marked = await db.transaction(async (tx) => {
      if (through && state !== "open") return markEventCard(tx, { entry: p.entry, through }, state, clock.now(), newId);
      return p.version !== undefined && (await markEntry(tx, { id: p.entry, version: p.version }, state, clock.now())) ? p.entry : undefined;
    });
    const ids = marked && marked !== p.entry ? [marked, p.entry] : [p.entry];
    const views = await entryViews(db, ids);
    const now = views.find((v) => v.view.id === (marked ?? p.entry));
    if (!now) return refuse("not_found");
    if (marked) {
      if (now.view.interaction_kind === "plugin_event") await this.deps.eventChanged?.(ids);
      const remaining = views.find((v) => v.view.id !== marked && isListed(v))?.view;
      return ok({ result: { entry: now.view, ...(remaining && { remaining }) }, effects: { inbox: ids } });
    }
    if (now.state === "gone") return refuse("conflict");
    return op === "inbox/done" && now.waits && now.view.version === p.version ? refuse("forbidden") : refuse("conflict", { current: JSON.parse(JSON.stringify(now.view)) });
  }

  async cleanup(): Promise<JobOutcome> {
    const { db, clock } = this.deps;
    const now = clock.now().getTime();
    const deleted = await deleteOldEntries(db, new Date(now - INBOX_KEEP_DAYS * DAY_MS), CLEANUP_BATCH);
    return { kind: "again", at: new Date(now + (deleted >= CLEANUP_BATCH ? 0 : CLEANUP_INTERVAL_MS)) };
  }
}

/** The transcript records when the agent took the message. Only questions care when the person sent it. */
export async function messageSentAt(db: SqlRunner, session: string, step: Extract<Step, { kind: "moved" }>): Promise<string> {
  if (!step.input) return step.at;
  return (await letterDelivery(db, session, step.input))?.input.created_at ?? step.at;
}

/** Each event's notice first: what else it says is about what was there before it. */
function inOrder(events: readonly EventEnvelope[], notices: readonly { readonly seq: number; readonly notice: Notice }[]): Step[] {
  const bySeq = new Map(notices.map(({ seq, notice }) => [seq, notice]));
  return events.flatMap((env) => {
    const notice = bySeq.get(env.seq);
    return [...(notice ? [{ kind: "notice" as const, notice }] : []), ...stepsOf(env)];
  });
}

function keysOf(session: string, steps: readonly Step[]): string[] {
  const keys = steps.flatMap((step) => (step.kind === "notice" ? [step.notice.key] : step.kind === "moved" ? [] : [askedKey(session, step.item)]));
  return [...new Set([...keys, endKey(session)])];
}
