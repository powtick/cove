// The wait state machine over a scripted session list and a fake clock.
import { expect, test } from "bun:test";
import type { SessionSummary } from "@agent-bridge/protocol";
import { isJsonObject, JsonValueSchema } from "@agent-bridge/protocol";

import { formatSendWait } from "../../src/cli/output.js";
import { type CliCaller, type WaitOutcome, type WaitTarget, waitForLetter, waitForSessions } from "../../src/cli/wait.js";
import type { CoveSession } from "../../src/ops/index.js";
import { CLI_WAIT_POLL_INTERVAL_MS } from "../../src/shared/constants.js";
import { now } from "../contract/fixtures.js";
import { FakeClock } from "../node/helpers.js";
import { CliPollScheduler } from "./poll-scheduler.js";

interface World {
  readonly active: readonly CoveSession[];
  readonly archived?: readonly CoveSession[];
}

/** Each target advances through the scripted worlds once per poll. */
class ScriptedWorlds implements CliCaller {
  readonly #polls = new Map<string, number>();

  constructor(private readonly worlds: readonly World[]) {}

  async call(op: string, params: Parameters<CliCaller["call"]>[1]) {
    if (op !== "session/list" || !isJsonObject(params) || typeof params.session !== "string" || !params.include_archived) throw new Error("expected an exact session query");
    const target = params.session;
    const index = this.#polls.get(target) ?? 0;
    const world = this.worlds[Math.min(index, this.worlds.length - 1)];
    const item = [...(world?.active ?? []), ...(world?.archived ?? [])].find((entry) => entry.summary.id === target);
    this.#polls.set(target, index + 1);
    const json: unknown = JSON.parse(JSON.stringify({ items: item === undefined ? [] : [item] }));
    return { ok: true as const, result: JsonValueSchema.parse(json) };
  }
}

function summary(id: string, changes: Partial<SessionSummary> = {}): SessionSummary {
  const base: SessionSummary = {
    id,
    agent: { id: "echo", name: "Echo", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity: "idle", since: now, fresh: true },
    created_at: now,
    updated_at: now,
    last_activity_at: now,
    pending_inputs: 0,
    pending_interactions: 0,
    read_only: false,
  };
  return { ...base, ...changes, state: { ...base.state, ...(changes.state ?? {}) } };
}

function session(id: string, changes: Partial<SessionSummary> = {}): CoveSession {
  const parsed = summary(id, changes);
  return {
    summary: parsed,
    device: "d1",
    created_by: { kind: "device", device: "d1" },
    branch_gone: false,
    opened_at: now,
    ...(parsed.archived_at === undefined ? {} : { archived_at: parsed.archived_at }),
  };
}

const working = (id: string) => session(id, { state: { presence: "live", activity: "working", since: now, fresh: true } });
const waiting = (id: string) => session(id, { state: { presence: "live", activity: "waiting", since: now, fresh: true } });
const later = "2030-01-07T09:00:00.000Z";

interface RunOptions {
  readonly sessions?: readonly string[];
  readonly targets?: readonly WaitTarget[];
  readonly any?: boolean;
  readonly timeoutMs?: number;
  readonly missingGraceMs?: number;
}

function run(worlds: readonly World[], options: RunOptions = {}): Promise<WaitOutcome> {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  return scheduler.finish(
    waitForSessions({
      targets: options.targets ?? (options.sessions ?? ["s1"]).map((target) => ({ session: target })),
      any: options.any ?? false,
      timeoutMs: options.timeoutMs ?? 10_000,
      call: new ScriptedWorlds(worlds),
      scheduler,
      now: () => clock.now(),
      ...(options.missingGraceMs === undefined ? {} : { missingGraceMs: options.missingGraceMs }),
    }),
  );
}

test("an idle session is already settled", async () => {
  const outcome = await run([{ active: [session("s1")] }]);
  expect(outcome).toMatchObject({ timed_out: false, missing: [], items: [{ session: "s1", state: "idle", settled: true }] });
});

test("a working turn settles once the session is idle", async () => {
  const outcome = await run([{ active: [working("s1")] }, { active: [session("s1")] }]);
  expect(outcome.items[0]).toMatchObject({ state: "idle", settled: true });
});

test("a wait follows the original id after a name is reused", async () => {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  const refs: string[] = [];
  const call: CliCaller = {
    async call(_op, params) {
      if (!isJsonObject(params) || typeof params.session !== "string") throw new Error("expected a session reference");
      refs.push(params.session);
      const item = refs.length === 1 ? working("s1") : session(params.session === "helper" ? "s2" : "s1");
      return { ok: true, result: JsonValueSchema.parse({ items: [item] }) };
    },
  };
  const result = await scheduler.finish(waitForSessions({ targets: [{ session: "helper" }], any: false, timeoutMs: 10_000, call, scheduler, now: () => clock.now() }));
  expect(refs).toEqual(["helper", "s1"]);
  expect(result.items[0]).toMatchObject({ session: "s1", settled: true });
});

test("waiting on a card counts as the turn ending", async () => {
  const outcome = await run([{ active: [waiting("s1")] }]);
  expect(outcome.items[0]).toMatchObject({ state: "waiting", settled: true });
});

test("waiting on a card settles even with a letter still queued", async () => {
  const queued = session("s1", {
    pending_inputs: 1,
    pending_interactions: 1,
    state: { presence: "live", activity: "waiting", since: now, fresh: true },
  });
  const outcome = await run([{ active: [queued] }]);
  expect(outcome.items[0]).toMatchObject({ state: "waiting", settled: true });
});

test("an idle session settles even with an unknown input left over", async () => {
  const outcome = await run([{ active: [session("s1", { pending_inputs: 1 })] }]);
  expect(outcome.items[0]).toMatchObject({ state: "idle", settled: true });
});

test("an exited session settles without an archive mark", async () => {
  const exited = session("s1", { state: { presence: "exited", activity: "idle", since: later, fresh: true } });
  const outcome = await run([{ active: [exited] }]);
  expect(outcome.items[0]).toMatchObject({ state: "exited", settled: true });
});

test("any settles on the first session, leaving the other one working", async () => {
  const outcome = await run([{ active: [working("s1"), session("s2")] }], { sessions: ["s1", "s2"], any: true });
  expect(outcome.items.find((item) => item.session === "s2")).toMatchObject({ state: "idle", settled: true });
  expect(outcome.items.find((item) => item.session === "s1")).toMatchObject({ state: "working", settled: false });
});

test("send --wait follows the receiving turn across unrelated completions", async () => {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  const states = [{ state: "queued" }, { state: "delivered", turn: "running" }, { state: "delivered", turn: "completed" }];
  const call: CliCaller = {
    async call(op, params) {
      expect([op, params]).toEqual(["session/read", { session: "s", input_id: "s:i" }]);
      const delivery = states.shift();
      return {
        ok: true,
        result: JsonValueSchema.parse({
          session: "s",
          delivery: { ...delivery, pending_inputs: 1, pending_interactions: 0 },
          turns: delivery?.turn === "completed" ? [{ id: "mine", user: [], replies: ["yes"] }] : [],
        }),
      };
    },
  };
  expect(await scheduler.finish(waitForLetter({ call, scheduler, now: () => clock.now(), timeoutMs: 10000 }, "s", "s:i"))).toMatchObject({ timedOut: false, reply: "yes" });
  expect(states).toHaveLength(0);
});

test.each(["waiting", "exited", "archived"])("the terminal shows the recipient's %s status while the input is queued", (state) => {
  const item = { session: "s1", state, pending_interactions: 0, pending_inputs: 1, settled: true };
  expect(formatSendWait({ input_id: "s1:u1", state: "queued" }, item, false, { json: false, isTTY: true })).toBe(`s1:u1 ${state}\n`);
});

test.each(["waiting", "exited", "archived"] as const)("send --wait returns immediately when the recipient is %s", async (waitState) => {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  const call: CliCaller = {
    async call() {
      const delivery = { state: "queued", pending_inputs: 1, pending_interactions: 1 };
      return { ok: true, result: { session: "s", turns: [], wait_state: waitState, ...(waitState === "waiting" && { delivery }) } };
    },
  };
  expect(await scheduler.finish(waitForLetter({ call, scheduler, now: () => clock.now(), timeoutMs: 10000 }, "s", "s:i"))).toMatchObject({ timedOut: false, wait_state: waitState });
  expect(clock.now()).toBe(Date.parse(now));
});

test("send --wait stops on cancellation including a return to the composer", async () => {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  const call: CliCaller = {
    async call() {
      return { ok: true, result: { session: "s", turns: [], delivery: { state: "cancelled", returned: true, pending_inputs: 0, pending_interactions: 0 } } };
    },
  };
  expect(await waitForLetter({ call, scheduler, now: () => clock.now(), timeoutMs: 10000 }, "s", "s:i")).toMatchObject({ timedOut: false, delivery: { state: "cancelled", returned: true } });
});

test("an idle summary with a running turn has not ended yet", async () => {
  const running = session("s1", {
    state: { presence: "live", activity: "idle", since: now, fresh: true },
    last_turn: { status: "running", prompt: "task" },
  });
  const ended = session("s1", { last_turn: { status: "completed", prompt: "task", ended_at: now } });
  const outcome = await run([{ active: [running] }, { active: [ended] }]);
  expect(outcome.items[0]).toMatchObject({ state: "idle", turn: "completed", settled: true });
});

test("a new session waits for its first turn", async () => {
  const noTurn = { active: [session("s1")] };
  const withTurn = { active: [session("s1", { state: { presence: "live", activity: "working", since: now, fresh: true }, last_turn: { status: "running", prompt: "task" } })] };
  const ended = { active: [session("s1", { last_turn: { status: "completed", prompt: "task", reply: "done", ended_at: now } })] };
  const outcome = await run([noTurn, withTurn, ended], { targets: [{ session: "s1", needsTurn: true }] });
  expect(outcome.items[0]).toMatchObject({ state: "idle", settled: true });
});

test("a turn that keeps working returns the stage at the timeout", async () => {
  const outcome = await run([{ active: [working("s1")] }], { timeoutMs: CLI_WAIT_POLL_INTERVAL_MS * 2 });
  expect(outcome).toMatchObject({ timed_out: true, missing: [], items: [{ session: "s1", state: "working", settled: false }] });
});

test("a session that never appears is reported missing after the grace", async () => {
  const outcome = await run([{ active: [] }], { missingGraceMs: CLI_WAIT_POLL_INTERVAL_MS });
  expect(outcome).toMatchObject({ timed_out: false, missing: ["s1"] });
});

test("an archived session is settled as archived", async () => {
  const archived = session("s1", { archived_at: later, state: { presence: "exited", activity: "idle", since: later, fresh: true } });
  const outcome = await run([{ active: [], archived: [archived] }]);
  expect(outcome.items[0]).toMatchObject({ state: "archived", settled: true });
});

test("a long letter wait renews the lease without acknowledging a timeout", async () => {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  let renewed = 0;
  const call: CliCaller = {
    reports: true,
    async call(op, params) {
      if (op === "session/report_wait") {
        expect(params).toEqual({ session: "s", input_id: "s:i" });
        renewed++;
        return { ok: true, result: {} };
      }
      return { ok: true, result: { session: "s", turns: [] } };
    },
  };
  const result = await scheduler.finish(waitForLetter({ call, scheduler, now: () => clock.now(), timeoutMs: 9000 }, "s", "s:i"));
  expect(result).toMatchObject({ timedOut: true });
  expect(renewed).toBe(3);
});

test("send --wait preserves the exact question identifier while the delivered turn is running", async () => {
  const clock = new FakeClock(Date.parse(now));
  const scheduler = new CliPollScheduler(clock);
  const call: CliCaller = {
    async call() {
      return {
        ok: true,
        result: { session: "s", turns: [], waiting_phase: "waiting/card-2", wait_state: "waiting", delivery: { state: "delivered", turn: "running", pending_inputs: 0, pending_interactions: 1 } },
      };
    },
  };
  expect(await waitForLetter({ call, scheduler, now: () => clock.now(), timeoutMs: 10000 }, "s", "s:i")).toMatchObject({ waiting_phase: "waiting/card-2", timedOut: false });
});
