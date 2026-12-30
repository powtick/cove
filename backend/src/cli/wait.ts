// `cove wait` and `cove create --wait`: ask the hub's session list until the target turns end, then let the
// caller read the reply. Time and timers come from outside so a test drives it with a fake clock.
import type { JsonValue } from "@agent-bridge/protocol";

import { type CoveSession, OPS } from "../ops/index.js";
import type { Scheduler } from "../platform/clock.js";
import { CLI_WAIT_MISSING_GRACE_MS, CLI_WAIT_POLL_INTERVAL_MS, REPORT_WAIT_MS } from "../shared/constants.js";
import type { CliClientResult } from "./client.js";

/** One `cli_call`; `CliSocketClient` provides it in the real CLI. */
export interface CliCaller {
  readonly reports?: boolean;
  call(op: string, params: JsonValue, files?: readonly string[]): Promise<CliClientResult>;
}

export interface WaitTarget {
  readonly session: string;

  /** Wait until a turn exists (a new session's first input). */
  readonly needsTurn?: boolean;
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

  sawTurn: boolean;
}

interface Evaluated {
  readonly item: WaitItem;
  readonly missing: boolean;
}

type ListFailure = Extract<CliClientResult, { readonly ok: false }>;

/** Wait for this input's own delivery record. An unrelated turn ending says nothing about it. */
export async function waitForLetter(options: Pick<WaitOptions, "timeoutMs" | "call" | "now" | "scheduler">, session: string, id: string) {
  const deadline = options.now() + options.timeoutMs;
  const renew = renewWait(options);
  for (;;) {
    await renew([session], id);
    const result = await options.call.call("session/read", { session, input_id: id });
    if (!result.ok) return result;
    const parsed = OPS["session/read"].result.safeParse(result.result);
    if (!parsed.success) return { ok: false as const, error: { name: "internal", message: "malformed letter status from the local node" } };
    const delivery = parsed.data.delivery;
    const settled =
      delivery !== undefined && (["failed", "unknown", "cancelled"].includes(delivery.state) || (delivery.state === "delivered" && delivery.turn !== undefined && delivery.turn !== "running"));
    const left = deadline - options.now();
    const waitState = settled ? undefined : parsed.data.wait_state;
    if (settled || waitState || left <= 0) {
      const reply = parsed.data.turns[0]?.replies.join("\n");
      return { ok: true as const, delivery, reply, waiting_phase: parsed.data.waiting_phase, wait_state: waitState, timedOut: !settled && !waitState };
    }
    await delay(Math.min(CLI_WAIT_POLL_INTERVAL_MS, left), options.scheduler);
  }
}

export async function waitForSessions(options: WaitOptions): Promise<WaitOutcome> {
  const started = options.now();
  const deadline = started + options.timeoutMs;
  const interval = options.pollIntervalMs ?? CLI_WAIT_POLL_INTERVAL_MS;
  const grace = options.missingGraceMs ?? CLI_WAIT_MISSING_GRACE_MS;
  const renew = renewWait(options);
  const progress: Progress[] = options.targets.map((target) => ({ ref: target.session, target, sawTurn: false }));

  for (;;) {
    await renew(progress.map((entry) => entry.ref));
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

  const summary = item.session.summary;
  const turnEnded = settledState(item);
  if (item.archived || summary.archived_at !== undefined || summary.state.presence === "exited" || summary.last_turn !== undefined) progress.sawTurn = true;
  const ready = turnEnded !== undefined && (!target.needsTurn || progress.sawTurn);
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

function renewWait({ call, now }: Pick<WaitOptions, "call" | "now">) {
  let next = now();
  return async (sessions: string[], input?: string) => {
    if (!call.reports || now() < next) return;
    next = now() + REPORT_WAIT_MS / 3;
    await Promise.all(sessions.map((session) => call.call("session/report_wait", { session, ...(input && { input_id: input }) })));
  };
}

function delay(ms: number, scheduler: Scheduler): Promise<void> {
  return new Promise((resolve) => {
    scheduler.scheduleOnce(resolve, ms);
  });
}
