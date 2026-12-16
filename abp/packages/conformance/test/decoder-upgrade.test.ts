import { describe, expect, test } from "bun:test";
import echo from "@agent-bridge/adapter-echo";
import { StoreUnavailableError } from "@agent-bridge/bridge";
import { SessionResultSchema, timestampFromMillis } from "@agent-bridge/protocol";

import { echoScript, type HostedWorldStore, hostedStores, MemoryStore, storeSuiteSummary, userTexts, World } from "../src/index.js";

const terminal = { writable: true, cols: 80, rows: 24 };
const workspace = { id: "w", name: "Project", branch: "topic" };
const mode = { id: "mode", category: "mode", label: "Permissions", value_source: "launch", settable: false };

/** The first bridge stored the session under the previous decoder id. */
class UpgradeStore extends MemoryStore {
  override beginEpoch(session: string, epoch: number, decoder: string) {
    return super.beginEpoch(session, epoch, epoch === 1 ? "echo/terminal@0" : decoder);
  }
}

async function launched(version: string) {
  const store = new UpgradeStore();
  const world = new World({ adapters: [echo], config: { allow_untested_writes: true, lifecycle: { agents: [{ id: echo.id, version, config: [mode] }] } } }, store);
  const client = await world.connect("desk");
  const { session } = SessionResultSchema.parse(await client.call("session/create", { agent: echo.id, idempotency_key: "create", workspace: workspace.id, config: { mode: "ask" } }));
  const id = session.id;
  await world.bridge.sessionFacts(id, { native_id: "native", workspace });
  await world.advance(1_000);
  return { world, store, id, run: session.run!.id, before: (await client.subscribe(id)).session };
}

/** The creation time is only in the summary. The first event records the running process. */
async function storedRun() {
  const store = new MemoryStore();
  const world = new World({ adapters: [echo], config: { history_page: 1 } }, store);
  const id = "interrupted";
  const created_at = "2025-12-01T00:00:00.000Z";
  const run = { id: "first", started_at: "2025-12-02T00:00:00.000Z", writable: true };
  const agent = { id: echo.id, version: "1.0.0", support: "supported" };
  const config = [{ ...mode, value: "ask" }];
  await store.beginEpoch(id, 1, "echo/terminal@0");
  await store.appendEvent(id, { session: id, epoch: 1, seq: 1, event: { type: "session_updated", patch: { agent, run, config, title: "Original", title_source: "auto" } } });
  await store.putSummary(storeSuiteSummary(id, created_at, { agent, created_at }));
  return { world, store, id, agent, run, config, created_at, spec: { id, agent: echo.id, terminal, reattach: { run: run.id } } };
}

describe("a decoder upgrade", () => {
  for (const version of ["1.0.0", "1.0.1"]) {
    test(`reattaching the launched ${version} keeps its version, timestamps and write capabilities`, async () => {
      const { world, store, id, run, before } = await launched(version);
      expect(before.capabilities["session.prompt@1"]).toBeDefined();
      const next = world.restart({ config: { history_page: 1, allow_untested_writes: true } });
      await next.open({ id, agent: echo.id, terminal, reattach: { run } });
      const client = await next.connect("phone");
      const { session, cursor } = await client.subscribe(id);
      expect(cursor.epoch).toBe(2);
      expect(session.agent).toEqual(before.agent);
      expect(session.run).toEqual(before.run);
      expect(session.created_at).toBe(before.created_at);
      expect(session.last_activity_at).toBe(before.last_activity_at);
      expect(session.workspace).toEqual(workspace);
      expect(session.native).toEqual(before.native);
      expect(session.config).toMatchObject([{ id: "mode", value: "ask", value_source: "launch" }]);
      expect(session.capabilities).toEqual(before.capabilities);
      expect(next.bridge.engine.profile(id)?.agent_version).toBe(version);
      expect(await store.readEvents(id, 2, { to: 1 })).toMatchObject([{ event: { type: "session_updated", patch: { agent: before.agent, run: before.run, capabilities: before.capabilities } } }]);
      expect(await client.call("sessions/list", {})).toMatchObject({ sessions: [{ id, agent: before.agent, created_at: before.created_at, read_only: false }] });
      await client.call("session/prompt", { session: id, input_id: "next", parts: [{ type: "text", text: "continue" }] });
      expect(next.typed(id)).toContain("continue");
    });
  }

  test("a hosted session reattaches before the store connects, keeps the latest run and decodes the gap once", async () => {
    const world = new World({ adapters: [echo], stores: hostedStores(), config: { history_page: 1, allow_untested_writes: true } });
    const store = world.store as HostedWorldStore;
    const hub = store.hub!;
    await store.ready;
    // Only the summary knows when the session was created. This run began much later.
    const id = "00000000-0000-7000-8000-000000000042";
    const created_at = "2025-12-30T09:00:00.000Z";
    const run = { id: "second", started_at: "2025-12-31T10:00:00.000Z", writable: true };
    const agent = { id: echo.id, version: "1.0.1", support: "untested" };
    const origin = { kind: "fork", from_session: "parent" };
    await store.beginEpoch(id, 3, "echo/terminal@0");
    await store.appendEvent(id, { session: id, epoch: 3, seq: 1, event: { type: "session_updated", patch: { origin, agent: { ...agent, version: "1.0.0", support: "supported" } } } });
    await store.appendEvent(id, { session: id, epoch: 3, seq: 2, event: { type: "session_updated", patch: { agent, run } } });
    await store.putSummary(storeSuiteSummary(id, run.started_at, { created_at, agent, origin }));
    await store.putSummary(storeSuiteSummary("newer"));
    await hub.settle();
    await hub.down();

    const next = world.restart();
    const spec = { id, agent: echo.id, terminal, reattach: { run: run.id } };
    await next.open(spec);
    await echoScript.deliver!(next, id, "during restart");
    expect((await next.store.head(id)).epoch).toBe(3);
    await hub.up();
    await next.bridge.storeConnected();
    const client = await next.connect("phone");
    const snapshot = await client.subscribe(id);
    expect(snapshot.cursor.epoch).toBe(4);
    expect(snapshot.session).toMatchObject({ created_at, agent, run, origin, native: { id: `n-${id}`, confidence: "confirmed" } });
    expect(snapshot.session.capabilities["session.prompt@1"]).toBeDefined();
    expect(userTexts(snapshot)).toEqual(["during restart"]);
    expect(next.errors()).toEqual([]);

    await next.advance(1_000);
    const again = next.restart();
    await again.open(spec);
    expect(again.bridge.engine.session(id)).toMatchObject({ created_at, agent, run, origin });
  });

  test("an unreadable second event page keeps the running version, start time and launch settings from the first", async () => {
    const { world, store, id, agent, run, config, created_at, spec } = await storedRun();
    await store.appendEvent(id, { session: id, epoch: 1, seq: 2, event: { type: "session_updated", patch: { workspace } } });
    const read = store.readEvents.bind(store);
    const pages: number[] = [];
    store.readEvents = async (session, epoch, range) => {
      if (epoch === 1) {
        pages.push(range?.from ?? 1);
        if (range?.from === 2) throw new Error("damaged event");
      }
      return read(session, epoch, range);
    };
    await world.open(spec);
    expect(pages).toEqual([1, 2]);
    const { session, cursor } = await (await world.connect("phone")).subscribe(id);
    expect(cursor.epoch).toBe(2);
    expect(session).toMatchObject({ agent, run, config, created_at, title: "Original" });
    expect(session.capabilities["session.prompt@1"]).toBeDefined();
  });

  test("a temporarily unavailable summary is read again after reconnecting", async () => {
    const { world, store, id, agent, run, created_at, spec } = await storedRun();
    const list = store.listSummaries.bind(store);
    store.listSummaries = () => Promise.reject(new StoreUnavailableError("disconnected while reading summaries"));
    await world.open(spec);
    expect((await store.head(id)).epoch).toBe(1);
    store.listSummaries = list;
    await world.bridge.storeConnected();
    expect((await store.head(id)).epoch).toBe(2);
    expect(world.bridge.engine.session(id)).toMatchObject({ created_at, agent, run, title: "Original" });
  });

  test("a damaged summary ends recording with a warning and uses the open time for creation", async () => {
    const { world, store, id, agent, run, spec } = await storedRun();
    const opened = timestampFromMillis(world.now);
    store.listSummaries = () => Promise.reject(new StoreUnavailableError());
    await world.open(spec);
    await world.advance(500);
    store.listSummaries = () => Promise.reject(new Error("damaged summary"));
    await world.bridge.storeConnected();
    expect((await store.head(id)).epoch).toBe(2);
    expect(world.notices).toContainEqual({
      kind: "diagnostic",
      diagnostic: expect.objectContaining({ code: "summary_unreadable", severity: "warning", session: id, message: expect.stringContaining("damaged summary") }),
    });
    const { session } = await (await world.connect("phone")).subscribe(id);
    expect(session).toMatchObject({ created_at: opened, agent, run });
    expect(session.capabilities["session.prompt@1"]).toBeDefined();
  });

  test("the current write policy takes precedence", async () => {
    const { world, id, run } = await launched("1.0.1");
    const next = world.restart({ config: { allow_untested_writes: false } });
    await next.open({ id, agent: echo.id, terminal, reattach: { run } });
    const session = next.bridge.engine.session(id)!;
    expect(session.agent.version).toBe("1.0.1");
    expect(session.capabilities["session.prompt@1"]).toBeUndefined();
    expect(session.withheld).toContainEqual({ capability: "session.prompt@1", reasons: ["untested_version"] });
  });

  test("an explicit version and a read-only terminal override the saved profile", async () => {
    const { world, id, run } = await launched("1.0.1");
    const next = world.restart();
    await next.open({ id, agent: echo.id, agent_version: "1.0.0", terminal: { ...terminal, writable: false }, reattach: { run } });
    const session = next.bridge.engine.session(id)!;
    expect(session.agent).toMatchObject({ version: "1.0.0", support: "supported" });
    expect(session.run?.writable).toBe(false);
    expect(session.capabilities["session.prompt@1"]).toBeUndefined();
  });

  test("a cold open and a different run do not inherit the launch version", async () => {
    for (const spec of [{}, { terminal, reattach: { run: "different" } }]) {
      const { world, id } = await launched("1.0.0");
      const next = world.restart();
      await next.open({ id, agent: echo.id, ...spec });
      const { session, cursor } = await (await next.connect("phone")).subscribe(id);
      expect(cursor.epoch).toBe(2);
      expect(session.run?.id).toBe(spec.reattach?.run);
      expect(session.agent.version).toBeUndefined();
      expect(session.config).toBeUndefined();
      expect(session.capabilities["session.prompt@1"]).toBeUndefined();
      expect(session.withheld?.find((w) => w.capability === "session.prompt@1")?.reasons).toContain("version_unknown");
    }
  });

  test("a cleared run cannot supply a version even if its id matches", async () => {
    const { world, id, run } = await launched("1.0.0");
    await world.bridge.closeSession(id);
    const next = world.restart();
    await next.open({ id, agent: echo.id, terminal, reattach: { run } });
    expect(next.bridge.engine.session(id)?.agent.version).toBeUndefined();
    expect(next.bridge.engine.profile(id)?.capabilities["session.prompt@1"]).toBeUndefined();
  });
});
