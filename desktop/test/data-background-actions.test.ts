import { expect, test } from "bun:test";
import type { Command, JsonValue, SessionSnapshot } from "@agent-bridge/protocol";
import { attachPending, BackgroundActions } from "../src/renderer/src/data/background-actions";
import { CoveError } from "../src/renderer/src/data/link";
import { backgroundError } from "../src/renderer/src/data/messages";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { makeT, STRINGS } from "../src/renderer/src/shared";
import { backgroundFixture, context } from "./background-fixture";

const at = "2026-12-05T10:31:00Z";
const key = "0190a8f0-0000-7000-8000-000000000111";

async function client(result: () => Promise<JsonValue>) {
  const { runtime, snapshot } = await backgroundFixture();
  const actions = new BackgroundActions(runtime);
  const commands: Command[] = [];
  // Each fixture owns its link. Only the command result is scripted.
  const link = runtime.link(context.hubId)!;
  link.command = (command) => {
    commands.push(command);
    return result();
  };
  function render(snap: SessionSnapshot) {
    const work = timelineOf(snap, context).work!;
    attachPending(work, actions.store.getState().get(work.session));
    actions.observe(work.session, snap.cursor.epoch, work);
    return work;
  }
  return { actions, commands, render, snapshot };
}

function echo(snap: SessionSnapshot, parent: string, text: string) {
  const last = snap.items.at(-1)!;
  snap.items.push({ ...last, id: `echo-${last.pos}`, pos: last.pos + 1, parent, body: { type: "user_message", origin: "client", text } });
}

test("the domain link strips the hub id, sends each native operation once and keeps the named refusal", async () => {
  const { wire, runtime, snapshot } = await backgroundFixture();
  const actions = new BackgroundActions(runtime);
  const snap = snapshot();
  const work = timelineOf(snap, context).work!;
  const sending = actions.send(work, "review", "again", key, at);
  const stopping = actions.stop(work, "serve", "0190a8f0-0000-7000-8000-000000000112");
  await wire.settle();
  await Promise.all([sending, stopping]);
  expect(wire.requests.filter((q) => ["session/agent_message", "session/background_stop"].includes(q.method))).toEqual([
    { method: "session/agent_message", params: { session: snap.session.id, agent: "review", text: "again", idempotency_key: key } },
    { method: "session/background_stop", params: { session: snap.session.id, task: "serve", idempotency_key: "0190a8f0-0000-7000-8000-000000000112" } },
  ]);
  expect(work.errors.get("serve")).toBe("capability_missing");
  expect(work.messages.get(key)?.error).toBe("capability_missing");
  actions.clearDomain(context.hubId);
  expect(actions.store.getState().size).toBe(0);
});

test("queued receipts survive re-render, history and other threads; one matching echo consumes just one request", async () => {
  const { actions, commands, render, snapshot } = await client(async () => ({ state: "queued" }));
  const snap = snapshot();
  echo(snap, "call-inner", "again");
  const work = render(snap);
  await actions.send(work, "inner", "again", key, at);
  await actions.send(work, "inner", "again", key, at);
  await actions.send(render(snap), "inner", "again", "second", at);
  expect(commands).toHaveLength(2);
  echo(snap, "call-review", "again");
  echo(snap, "call-inner", "different");
  expect([...render(snap).messages.values()].map((m) => m.queued)).toEqual([true, true]);
  echo(snap, "call-inner", "again");
  expect([...render(snap).messages.keys()]).toEqual(["second"]);
  echo(snap, "call-inner", "again");
  expect(render(snap).messages.size).toBe(0);
  expect(actions.store.getState().size).toBe(0);
});

test("an early delivery or a different epoch cannot be overwritten by a late reply", async () => {
  const result = Promise.withResolvers<JsonValue>();
  const { actions, render, snapshot } = await client(() => result.promise);
  const snap = snapshot();
  const send = actions.send(render(snap), "inner", "early", key, at);
  echo(snap, "call-inner", "early");
  expect(render(snap).messages.size).toBe(0);
  result.resolve({ state: "queued" });
  await send;
  expect(render(snap).messages.size).toBe(0);
  await actions.send(render(snap), "inner", "again", "another", at);
  snap.cursor.epoch++;
  expect(render(snap).messages.size).toBe(0);
  expect(actions.store.getState().size).toBe(0);
});

test("reject, absent and read-only capabilities send nothing; explicit retry keeps the original idempotency key", async () => {
  let fail = true;
  const { actions, render, commands, snapshot } = await client(async () => {
    if (fail) throw new CoveError("timed_out");
    return { state: "delivered" };
  });
  const snap = snapshot();
  snap.session.capabilities["session.agent_message@1"] = { while_running: "reject" };
  await actions.send(render(snap), "index", "busy", key, at);
  await actions.send(render(snapshot("codex")), "review", "read-only", key, at);
  const readonly = timelineOf(snap, { ...context, writable: false }).work!;
  expect(readonly.composer(readonly.byId.get("done"))).toBeUndefined();
  await actions.send(readonly, "done", "read-only", key, at);
  expect(timelineOf(snapshot("codex"), { ...context, writable: false }).work?.shells).toEqual([]);
  await actions.stop(readonly, "serve", key);
  expect(commands).toHaveLength(0);
  await actions.send(render(snap), "done", "ok", key, at);
  expect(render(snap).messages.get(key)).toMatchObject({ queued: false, error: "timed_out", retryable: true });
  fail = false;
  await actions.send(render(snap), "done", "ok", key, at);
  expect(commands[0]).toEqual(commands[1]);
  expect(render(snap).messages.get(key)).toEqual({ agent: "done", queued: false, text: "ok", at });
});

test("a stop waits for the subscription and a bulk stop never includes a monitor or agent", async () => {
  const { actions, render, commands, snapshot } = await client(async () => ({}));
  const snap = snapshot("codex");
  await actions.stop(render(snap), undefined, key);
  await actions.stop(render(snap), undefined, "duplicate");
  expect(render(snap).batch).toEqual(new Set(["serve", "build"]));
  expect(commands).toEqual([{ method: "session/background_stop", params: { session: snap.session.id, all: true, idempotency_key: key } }]);
  snap.session.state.background!.tasks = [];
  expect(render(snap).batch.size).toBe(0);
  const single = snapshot();
  await actions.stop(render(single), "serve", "one");
  await actions.stop(render(single), "serve", "two");
  expect(commands).toHaveLength(2);
  expect(render(single).stops.has("serve")).toBe(true);
  single.session.state.background!.tasks = [];
  expect(render(single).stops.size).toBe(0);
});

test("disconnected messages offer a manual retry even without a retryable flag", async () => {
  const { actions, render, snapshot, commands } = await client(async () => {
    throw new CoveError("not_connected");
  });
  const work = render(snapshot());
  await actions.send(work, "review", "wait", key, at);
  expect(work.messages.get(key)).toMatchObject({ error: "not_connected", retryable: true, queued: false });
  expect(commands).toHaveLength(1);
});

test("malformed write receipts fail without reporting delivery or leaving a stop in progress", async () => {
  const { actions, render, commands, snapshot } = await client(async () => null);
  const work = render(snapshot());
  await actions.send(work, "review", "bad", key, at);
  await actions.stop(work, "serve", "stop");
  expect(commands).toHaveLength(2);
  expect(work.messages.get(key)).toMatchObject({ error: "bad_response", queued: false, retryable: false });
  expect(work.errors.get("serve")).toBe("bad_response");
  expect(work.stops.has("serve")).toBe(false);
});

test("a bulk stop retryable store_failed error records the raw name, does not auto-retry, and allows a manual retry", async () => {
  let reject = true;
  const { actions, render, commands, snapshot } = await client(async () => {
    if (reject) throw new CoveError("store_failed", {}, true);
    return {};
  });
  const snap = snapshot("codex");
  await actions.stop(render(snap), undefined, key);
  expect(commands).toEqual([{ method: "session/background_stop", params: { session: snap.session.id, all: true, idempotency_key: key } }]);
  const failed = render(snap);
  expect(failed.errors.get(undefined)).toBe("store_failed");
  expect(failed.batch.size).toBe(0);
  expect(failed.shells.map((s) => s.id)).toEqual(["serve", "build"]);

  reject = false;
  const retryKey = "0190a8f0-0000-7000-8000-000000000113";
  await actions.stop(failed, undefined, retryKey);
  expect(commands).toEqual([
    { method: "session/background_stop", params: { session: snap.session.id, all: true, idempotency_key: key } },
    { method: "session/background_stop", params: { session: snap.session.id, all: true, idempotency_key: retryKey } },
  ]);
  const retrying = render(snap);
  expect(retrying.errors.has(undefined)).toBe(false);
  expect(retrying.batch).toEqual(new Set(["serve", "build"]));
});

test("agent message refusal names resolve to the design strings", () => {
  const t = makeT(STRINGS.zh);
  for (const name of ["constructor", "toString"]) {
    expect(backgroundError(t, name, "errors.cannotSend")).toBe(t("errors.cannotSend"));
  }
  for (const [code, name] of Object.entries({
    unknown_subagent: "unknownSubagent",
    invalid_target: "invalidTarget",
    not_idle: "agentNotIdle",
    capability_missing: "readOnly",
    archived: "readOnly",
  })) {
    expect(backgroundError(t, code, "errors.cannotSend")).toBe(t(`errors.${name}`));
  }
});

test("only known stop failures explain a refusal", () => {
  for (const t of [makeT(STRINGS.zh), makeT(STRINGS.en)]) {
    for (const [code, name] of Object.entries({
      unknown_task: "unknownTask",
      task_not_stoppable: "taskNotStoppable",
      invalid_target: "stopInvalidTarget",
      capability_missing: "stopAllUnavailable",
    })) {
      expect(backgroundError(t, code, "errors.cannotStop")).toBe(t(`errors.${name}`));
    }
    for (const code of ["store_failed", "unexpected", "constructor", "not_idle", "archived", "unknown_subagent", "timed_out"]) {
      expect(backgroundError(t, code, "errors.cannotStop")).toBe(t("errors.cannotStop"));
    }
  }
});
