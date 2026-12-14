// `cove wait` and `cove send/create --wait`: ask the hub's session list until the target turns end, then let the
// caller read the reply. Time and timers come from outside so a test drives it with a fake clock.
import type { JsonValue } from "@agent-bridge/protocol";

import { type CoveSession, OPS } from "../ops/index.js";
import type { Scheduler } from "../platform/clock.js";
import { CLI_WAIT_MISSING_GRACE_MS, CLI_WAIT_POLL_INTERVAL_MS } from "../shared/constants.js";
import type { CliClientResult } from "./client.js";

/** One `cli_call`; `CliSocketClient` provides it in the real CLI. */
export interface CliCaller {
  call(op: string, params: JsonValue, files?: readonly string[]): Promise<CliClientResult>;
}

/** What a session's summary looked like before a message was sent. */
export type SessionBaseline = CoveSession["summary"];

export interface WaitTarget {
  readonly session: string;
  readonly baseline?: SessionBaseline;
  /** Wait until a turn exists (a new session's first input). */
  readonly needsTurn?: boolean;
  /** Wait until the session changes after the baseline (a message just sent). */
  readonly needsChange?: boolean;
}

export interface WaitItem {
  readonly session: string;
  /** `idle`, `waiting`, `exited`, `archived`, `working`, `starting`, or `unknown`. */
  readonly state: string;
  /** `last_turn.status` of the session: `completed`, `interrupted`, `failed` or `unknown` once it ended. */
  readonly turn?: string;
  readonly pending_interactions: number;
  readonly pending_inputs: number;
  /** The turn the wait was for is over (or the session ended). */
  readonly settled: boolean;
}

export interface WaitOutcome {
  readonly timed_out: boolean;
  /** Sessions that did not appear on the hub at all. */
  readonly missing: readonly string[];
  readonly items: readonly WaitItem[];
  /** A session-list call failed; the caller prints it instead of waiting on. */
  readonly error?: ListFailure["error"];
}

export interface WaitOptions {
  readonly targets: readonly WaitTarget[];
  readonly any: boolean;
  readonly timeoutMs: number;
  readonly call: CliCaller;
  readonly scheduler: Scheduler;
  readonly now: () => number;
  readonly pollIntervalMs?: number;
  readonly missingGraceMs?: number;
}

interface Found {
  readonly session: CoveSession;
  readonly archived: boolean;
}

interface Progress {
  /** The reference the caller gave, then the session id the hub resolved it to, so later polls keep addressing the same session. */
  ref: string;
  readonly target: WaitTarget;
  changed: boolean;
  sawTurn: boolean;
}

interface Evaluated {
  readonly item: WaitItem;
  readonly missing: boolean;
}

type ListFailure = Extract<CliClientResult, { readonly ok: false }>;

/** Reads a session's pre-send summary; `undefined` when it is not listed (or the read failed). */
export async function readBaseline(call: CliCaller, session: string): Promise<SessionBaseline | undefined> {
  const found = await findSessions(call, [session]);
  return found.ok ? found.value.get(session)?.session.summary : undefined;
}

export async function waitForSessions(options: WaitOptions): Promise<WaitOutcome> {
  const started = options.now();
  const deadline = started + options.timeoutMs;
  const interval = options.pollIntervalMs ?? CLI_WAIT_POLL_INTERVAL_MS;
  const grace = options.missingGraceMs ?? CLI_WAIT_MISSING_GRACE_MS;
  // Each target kept next to what it showed since the baseline, so every poll compares the same two.
  const progress: Progress[] = options.targets.map((target) => ({ ref: target.session, target, changed: false, sawTurn: false }));

  for (;;) {
    const found = await findSessions(
      options.call,
      progress.map((entry) => entry.ref),
    );
    if (!found.ok) return { timed_out: false, missing: [], items: [], error: found.error };

    const evaluated = progress.map((entry) => {
      const item = found.value.get(entry.ref);
      if (item !== undefined) entry.ref = item.session.summary.id;
      return evaluateTarget({ ref: entry.ref, target: entry.target, item, progress: entry, now: options.now(), started, grace });
    });
    const missing = evaluated.filter((entry) => entry.missing).map((entry) => entry.item.session);
    const items = evaluated.map((entry) => entry.item);
    if (missing.length > 0) return { timed_out: false, missing, items };
    const settled = items.filter((item) => item.settled).length;
    if (options.any ? settled > 0 : settled === options.targets.length) return { timed_out: false, missing: [], items };
    const left = deadline - options.now();
    if (left <= 0) return { timed_out: true, missing: [], items };
    await delay(Math.min(interval, left), options.scheduler);
  }
}

interface EvaluateInput {
  readonly ref: string;
  readonly target: WaitTarget;
  readonly item: Found | undefined;
  readonly progress: Progress;
  readonly now: number;
  readonly started: number;
  readonly grace: number;
}

function evaluateTarget({ ref, target, item, progress, now, started, grace }: EvaluateInput): Evaluated {
  if (item === undefined) return { item: unknownItem(ref), missing: now - started >= grace };
  markProgress(target, item.session, progress);
  const summary = item.session.summary;
  const turnEnded = settledState(item);
  // `send --wait` waits for its own letter to leave the queue: an idle session with more held inputs than the
  // baseline still has it queued. `waiting` counts as ended whatever is held (the person has a card to answer).
  const queuedBehind = turnEnded === "idle" && target.baseline !== undefined && summary.pending_inputs > target.baseline.pending_inputs;
  const ready = turnEnded !== undefined && !queuedBehind && (!target.needsTurn || progress.sawTurn) && (!target.needsChange || progress.changed);
  return {
    item: {
      session: ref,
      state: turnEnded ?? activityState(item),
      ...(summary.last_turn === undefined ? {} : { turn: summary.last_turn.status }),
      pending_interactions: summary.pending_interactions,
      pending_inputs: summary.pending_inputs,
      settled: ready,
    },
    missing: false,
  };
}

function unknownItem(session: string): WaitItem {
  return { session, state: "unknown", pending_interactions: 0, pending_inputs: 0, settled: false };
}

/** Keeps what the session did since the baseline and whether a turn was ever seen. */
function markProgress(target: WaitTarget, session: CoveSession, progress: Progress): void {
  const summary = session.summary;
  if (session.summary.archived_at !== undefined || summary.state.presence === "exited" || summary.last_turn !== undefined) progress.sawTurn = true;
  if (target.baseline === undefined) {
    progress.changed = progress.changed || summary.last_turn !== undefined || summary.pending_inputs > 0 || summary.state.activity === "working";
  } else if (changedSince(target.baseline, session)) {
    progress.changed = true;
  }
}

function endedState(item: Found): string | undefined {
  if (item.archived || item.session.summary.archived_at !== undefined) return "archived";
  return item.session.summary.state.presence === "exited" ? "exited" : undefined;
}

function settledState(item: Found): string | undefined {
  const ended = endedState(item);
  if (ended !== undefined) return ended;
  const summary = item.session.summary;
  // `waiting` counts as ended whatever is held; `idle` does not need the held inputs to be 0, but a turn the
  // summary still marks running means an idle caught mid-update (the turn has not ended yet).
  if (summary.state.activity === "waiting") return "waiting";
  if (summary.state.activity !== "idle") return undefined;
  return summary.last_turn?.status === "running" ? undefined : "idle";
}

function activityState(item: Found): string {
  const ended = endedState(item);
  if (ended !== undefined) return ended;
  const summary = item.session.summary;
  if (summary.state.activity === "idle" || summary.state.activity === "waiting" || summary.state.activity === "working") return summary.state.activity;
  return summary.state.presence === "starting" ? "starting" : "unknown";
}

/** Whether the session did anything since the baseline: a new activity stamp, a working turn, another held input, or a different last turn. */
function changedSince(baseline: SessionBaseline, session: CoveSession): boolean {
  const summary = session.summary;
  if (summary.last_activity_at > baseline.last_activity_at) return true;
  if (summary.state.activity === "working") return true;
  if (summary.pending_inputs > baseline.pending_inputs) return true;
  const turn = summary.last_turn;
  const before = baseline.last_turn;
  if (turn === undefined) return false;
  if (before === undefined) return true;
  return turn.prompt !== before.prompt || turn.status !== before.status || turn.ended_at !== before.ended_at;
}

/** Ask the hub for the exact session, including archived sessions. A new session may not have a summary yet. */
async function findSessions(call: CliCaller, sessions: readonly string[]): Promise<{ readonly ok: true; readonly value: Map<string, Found> } | ListFailure> {
  const queries = [...new Set(sessions)];
  const replies = await Promise.all(queries.map(async (session) => ({ session, reply: await call.call("session/list", { session, include_archived: true, limit: 1 }) })));
  const found = new Map<string, Found>();
  for (const { session, reply } of replies) {
    if (!reply.ok) return reply;
    const parsed = OPS["session/list"].result.safeParse(reply.result);
    if (!parsed.success) return { ok: false, error: { name: "internal", message: "malformed session list from the local node" } };
    const item = parsed.data.items[0];
    if (item !== undefined) found.set(session, { session: item, archived: item.archived_at !== undefined });
  }
  return { ok: true, value: found };
}

function delay(ms: number, scheduler: Scheduler): Promise<void> {
  return new Promise((resolve) => {
    scheduler.scheduleOnce(resolve, ms);
  });
}
