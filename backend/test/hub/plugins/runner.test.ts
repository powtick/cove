// One plugin's process, with a fake clock and a plugin in memory.
import { describe, expect, test } from "bun:test";

import { PluginLog } from "../../../src/hub/modules/plugins/log.js";
import { PluginRunner, type RunSpec } from "../../../src/hub/modules/plugins/runner.js";
import {
  PLUGIN_LOG_LINES,
  PLUGIN_PING_INTERVAL_MS,
  PLUGIN_RESTART_INITIAL_MS,
  PLUGIN_RESTART_MAX_MS,
  PLUGIN_STABLE_MS,
  PLUGIN_START_TIMEOUT_MS,
  PLUGIN_STOP_GRACE_MS,
} from "../../../src/shared/constants.js";
import { FakeScheduler } from "../support/fakes.js";
import { answered, FakePlugins, obliging, settled } from "./fake.js";

const spec: RunSpec = { child: { program: "bun", args: [], cwd: "/plugins/one", env: {}, maxLineBytes: 1000 }, initialize: { protocol: 1 }, events: { cursor: "7" } };

function fixture() {
  let now = 0;
  const scheduler = new FakeScheduler(() => now);
  const fake = new FakePlugins();
  const log = new PluginLog(() => new Date(now));
  const phases: string[] = [];
  const notified: string[] = [];
  const runner: PluginRunner = new PluginRunner({
    spawn: fake.spawn,
    scheduler,
    log,
    events: {
      request: async () => ({ ok: true, result: {} }),
      notification: (method) => notified.push(method),
      changed: () => phases.push(runner.phase),
    },
  });
  const pass = async (ms: number) => {
    now += ms;
    scheduler.runDue();
    await settled();
  };
  return { runner, fake, log, phases, notified, pass };
}

describe("starting", () => {
  test("greets the plugin, then lets it receive from where it was", async () => {
    const { runner, fake, phases } = fixture();
    expect(await runner.start(spec)).toEqual({ ok: true });
    expect(fake.last.received).toEqual([
      { method: "initialize", params: { protocol: 1 } },
      { method: "events/start", params: { cursor: "7" } },
    ]);
    expect(phases).toEqual(["starting", "ready"]);
  });

  test("a plugin without events runs all the same", async () => {
    const { runner, fake } = fixture();
    fake.behaviour = (method) => (method === "events/start" ? { error: "no", code: -32601 } : answered());
    expect(await runner.start(spec)).toEqual({ ok: true });
  });

  test("says why it did not start: it ended, refused, or never answered", async () => {
    const { runner, fake, pass } = fixture();
    fake.behaviour = () => ({ error: "no config" });
    expect(await runner.start(spec)).toEqual({ ok: false, reason: "no config" });
    fake.behaviour = () => undefined;
    const silent = runner.start(spec);
    await settled();
    await pass(PLUGIN_START_TIMEOUT_MS);
    expect(await silent).toEqual({ ok: false, reason: "it did not answer within 30 seconds" });
    const ended = runner.start(spec);
    await settled();
    fake.last.exit(3);
    expect(await ended).toEqual({ ok: false, reason: "it ended with code 3" });
    expect(runner.phase).toBe("waiting");
  });

  test("a second start replaces the first: only one process is left", async () => {
    const { runner, fake } = fixture();
    const first = runner.start(spec);
    const second = runner.start({ ...spec, initialize: { protocol: 2 } });
    expect((await first).ok).toBe(false);
    expect(await second).toEqual({ ok: true });
    expect(fake.children.filter((child) => child.signals.length === 0)).toHaveLength(1);
    expect(fake.last.paramsOf("initialize")).toEqual({ protocol: 2 });
  });
});

describe("staying up", () => {
  test("starts again after a crash, waiting twice as long each time, and tells after the third", async () => {
    const { runner, fake, pass } = fixture();
    await runner.start(spec);
    fake.behaviour = () => ({ error: "broken" });
    fake.last.exit(1);
    await settled();
    expect(runner.phase).toBe("waiting");
    for (const [failures, delay] of [PLUGIN_RESTART_INITIAL_MS, PLUGIN_RESTART_INITIAL_MS * 2].entries()) {
      expect(runner.failure).toBeUndefined();
      await pass(delay - 1);
      expect(fake.children).toHaveLength(failures + 1);
      await pass(1);
      expect(fake.children).toHaveLength(failures + 2);
    }
    expect(runner.failure).toBe("broken");
    // It never gives up, and never waits longer than five minutes.
    for (let i = 0; i < 12; i++) await pass(PLUGIN_RESTART_MAX_MS);
    fake.behaviour = obliging();
    await pass(PLUGIN_RESTART_MAX_MS);
    expect(runner.phase).toBe("ready");
    await pass(PLUGIN_STABLE_MS);
    expect(runner.failure).toBeUndefined();
  });

  test("restarts one that no longer answers pings; an answer in between counts as life", async () => {
    const { runner, fake, pass } = fixture();
    await runner.start(spec);
    let silent = true;
    fake.behaviour = obliging();
    const pinged = fake.last;
    fake.behaviour = (method) => (method === "ping" && silent ? undefined : answered());
    await pass(PLUGIN_PING_INTERVAL_MS);
    await pass(PLUGIN_PING_INTERVAL_MS);
    expect(fake.last).toBe(pinged);
    silent = false;
    await pass(PLUGIN_PING_INTERVAL_MS);
    silent = true;
    await pass(PLUGIN_PING_INTERVAL_MS);
    expect(runner.phase).toBe("ready");
    for (let i = 0; i < 3; i++) await pass(PLUGIN_PING_INTERVAL_MS);
    expect(fake.children.length).toBeGreaterThan(1);
  });

  test("stopping asks first, forces after five seconds, and starts nothing again", async () => {
    const { runner, fake, pass } = fixture();
    fake.obedient = false;
    await runner.start(spec);
    const waiting = runner.call("tools/call", {});
    const stopped = runner.stop();
    await settled();
    expect(await waiting).toMatchObject({ ok: false, reason: "closed" });
    expect(fake.last.signals).toEqual(["SIGTERM"]);
    await pass(PLUGIN_STOP_GRACE_MS);
    await stopped;
    expect(fake.last.signals).toEqual(["SIGTERM", "SIGKILL"]);
    await pass(PLUGIN_RESTART_MAX_MS);
    expect(fake.children).toHaveLength(1);
    expect(await runner.call("tools/call", {})).toMatchObject({ ok: false, reason: "closed" });
  });
});

describe("the log", () => {
  test("keeps what is not a message, without secrets, and only the last lines", async () => {
    const { runner, fake, log, notified } = fixture();
    log.hide(["s3cret-token", "ok"]);
    await runner.start(spec);
    fake.last.events.line("hello from console.log");
    fake.last.events.line('{"not":"ours"}');
    fake.last.events.error("token s3cret-token ok");
    fake.last.notify("problem", { message: "down" });
    expect(log.lines.map((line) => line.text)).toEqual(["hello from console.log", '{"not":"ours"}', "token ••• ok"]);
    expect(notified).toEqual(["problem"]);
    for (let i = 0; i < PLUGIN_LOG_LINES + 5; i++) log.write(`line ${i}`);
    expect(log.lines).toHaveLength(PLUGIN_LOG_LINES);
    expect(log.lines.at(-1)?.text).toBe(`line ${PLUGIN_LOG_LINES + 4}`);
  });
});
