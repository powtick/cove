// B2 regression across the production node runtime and hub, with no TCP listeners or external processes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type RawRecord, utf8Encode } from "@agent-bridge/protocol";

import { CliSocketClient } from "../../src/cli/client.js";
import { PostgresAbpStore } from "../../src/hub/db/abp-store/store.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { NODE_RECONNECT_INITIAL_MS, RESOURCES_INTERVAL_S, RESOURCES_LIVE_INTERVAL_S } from "../../src/shared/constants.js";
import { readResult } from "../contract/case.js";
import { ids } from "../contract/fixtures.js";
import { changes, contains, unwatch, watch } from "../contract/topics.js";
import { probeAgent, RealHubNodeFixture } from "./real-hub-fixture.js";

describe("B2 real node and hub", () => {
  let fixture: RealHubNodeFixture | undefined;

  beforeEach(async () => {
    fixture = await RealHubNodeFixture.create();
  });

  afterEach(async () => {
    const current = fixture;
    fixture = undefined;
    await current?.close();
  });

  test("authenticates both links and publishes node reports at the subscribed cadence", async () => {
    const f = fixture!;
    await f.startHub();
    const node = await f.startNode();
    await f.waitForLinks(node);
    await f.wire.settled();
    expect(node.control.welcome).toMatchObject({ device_id: ids.personalDevice, host_id: ids.personalHost });
    expect(
      f.wire.down
        .filter((frame) => frame.type === "link_open")
        .map((frame) => frame.kind)
        .sort(),
    ).toEqual(["bridge", "store"]);

    const client = await f.openOwner();
    try {
      const listed = readResult(await client.call(opMethod("device/list"), {}), OPS["device/list"].result);
      await watch(client, "devices", listed.cursor);
      const reports = () => f.wire.up.filter((frame) => frame.type === "agents_probed").length;
      const unchanged = reports();
      await node.agents.probeNow();
      expect(reports()).toBe(unchanged);
      const version = "1.0.1";
      f.probeVersion = version;
      await node.agents.probeNow();
      await f.wire.settled();
      expect(reports()).toBe(unchanged + 1);
      expect(
        changes(client.peer, "devices").some(({ raw }) =>
          contains(raw, {
            upserts: [{ id: ids.personalDevice, node: { agents: [{ agent: probeAgent, version }] } }],
          }),
        ),
      ).toBe(true);
      await unwatch(client, "devices");

      const project = join(f.homeDir, "project");
      mkdirSync(project);
      const workspace = "fixture-local-project";
      await node.repos.register(project, "added", workspace);
      await node.worktrees.scanNow();
      await f.wire.settled();
      const workspaces = readResult(await client.call(opMethod("worktree/list"), { device: ids.personalDevice }), OPS["worktree/list"].result);
      expect(workspaces.items.find((item) => item.id === workspace)).toMatchObject({ kind: "dir", path: project });

      expect(node.resources.intervalSeconds).toBe(RESOURCES_INTERVAL_S);
      await watch(client, "device_resources", undefined, undefined, true);
      expect(node.resources.intervalSeconds).toBe(RESOURCES_LIVE_INTERVAL_S);
      client.peer.drain(); // Discard the initial empty resource snapshot.
      const samples = () => f.wire.up.filter((frame) => frame.type === "resources").length;
      const initial = samples();
      await f.scheduler.advanceBy(RESOURCES_LIVE_INTERVAL_S * 1_000 - 1);
      expect(samples()).toBe(initial);
      await f.scheduler.advanceBy(1);
      await f.wire.settled();
      expect(samples()).toBe(initial + 1);
      expect(changes(client.peer, "device_resources")).toHaveLength(1);

      await unwatch(client, "device_resources");
      expect(node.resources.intervalSeconds).toBe(RESOURCES_INTERVAL_S);
    } finally {
      await client.peer.close();
    }
    const beforeIdle = f.wire.up.filter((frame) => frame.type === "resources").length;
    await f.scheduler.advanceBy(RESOURCES_INTERVAL_S * 1_000 - 1);
    expect(f.wire.up.filter((frame) => frame.type === "resources")).toHaveLength(beforeIdle);
    await f.scheduler.advanceBy(1);
    await f.wire.settled();
    expect(f.wire.up.filter((frame) => frame.type === "resources")).toHaveLength(beforeIdle + 1);
  });

  test("backfills offline data and preserves the terminal and session attribution across restarts", async () => {
    const f = fixture!;
    // A locally running session is the fixture. Online launch_params belongs to B4.
    const node = await f.startNode();
    const session = ids.session;
    const launch = await node.launcher.launch(session, { abp_session: session, mode: "new" }, { program: probeAgent, args: [], env: {} }, {});
    if (!launch.ok || launch.run === undefined || launch.terminal === undefined) throw new Error("local fixture did not start a terminal");
    await node.bridge.openSession({ id: session, source: "terminal", agent: probeAgent, run: launch.run, terminal: launch.terminal });
    const sessionId = f.launchedSession;
    if (sessionId !== session) throw new Error("launcher did not identify the session in the terminal environment");

    await f.startHub();
    await f.scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS);
    await f.waitForLinks(node);

    // The echo adapter's hooks and transcript, as its process would write them: a real Bridge turn for the store.
    const transcript = join(f.homeDir, ".echo", "sessions", "fixture.jsonl");
    mkdirSync(join(f.homeDir, ".echo", "sessions"), { recursive: true });
    writeFileSync(transcript, `${JSON.stringify({ type: "session", id: session })}\n`);
    const hook = (event: string, more?: Record<string, string>) => node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event, session_id: session, ...more })));
    expect((await hook("SessionStart", { transcript_path: transcript })).status).toBe(200);
    expect((await hook("UserPromptSubmit", { prompt: "From the real bridge" })).status).toBe(200);
    appendFileSync(transcript, `${JSON.stringify({ type: "agent", id: "bridge-reply", text: "From the real bridge reply" })}\n`);
    await node.bridge.fileChanged(transcript);
    expect((await hook("Stop")).status).toBe(200);
    await node.bridge.idle();
    await node.store.flush();
    await f.wire.settled();

    f.emitTerminal("before-disconnect");
    await node.terminals.settled(session);
    await node.bridge.idle();
    await f.waitForLinks(node);
    const persisted = new PostgresAbpStore(f.db);
    const before = await persisted.readRaw(session);
    await f.stopHub();
    expect(node.control.connected).toBe(false);
    f.emitTerminal("while-hub-offline");
    await node.terminals.settled(session);
    await node.bridge.idle();
    const next = (await node.store.head(session)).raw_seq + 1;
    const offline: RawRecord[] = [
      { seq: next, channel: "hook", data: { text: "offline-1" } },
      { seq: next + 1, channel: "hook", data: { text: "offline-2" } },
    ];
    for (const record of offline) await node.store.appendRaw(session, record);
    expect(node.store.unacknowledged).toBeGreaterThanOrEqual(offline.length);
    expect(node.outbox.pendingBytes).toBeGreaterThan(0);
    expect(await persisted.readRaw(session)).toEqual(before);

    await f.startHub();
    await f.scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS);
    await f.waitForLinks(node);
    // A store read is ordered behind earlier writes on this link. Flush only
    // checkpoints acknowledgements already seen.
    expect(await node.store.readRaw(session, { from: next })).toEqual(offline);
    await node.store.flush();
    expect((await persisted.readRaw(session)).filter((record) => record.seq >= next)).toEqual(offline);
    expect(node.outbox.pendingBytes).toBe(0);

    await node.stop({ detachTerminals: true });
    await f.wire.settled();
    f.emitTerminal("while-node-stopped");
    const restarted = await f.startNode();
    await f.waitForLinks(restarted);
    expect(f.terminalCount).toBe(1);
    expect(restarted.reattachedTerminals).toHaveLength(1);
    expect(restarted.reattachedTerminals[0]).toMatchObject({ session, alive: true });
    expect(restarted.terminals.snapshot(session)?.lines.slice(0, 3)).toEqual(["before-disconnect", "while-hub-offline", "while-node-stopped"]);
    const client = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const reply = await client.call({ op: "session/list", params: {}, sessionId });
    if (!reply.ok) throw new Error(`restarted session CLI refused: ${reply.error.name}`);
    expect(OPS["session/list"].result.parse(reply.result).items.some((entry) => entry.summary.id === session)).toBe(true);

    // `cove read` goes through the hub's hosted store for the turns and through this node for the screen.
    const read = await client.call({ op: "session/read", params: { session: ids.secondSession }, sessionId });
    if (!read.ok) throw new Error(`read refused: ${read.error.name}`);
    expect(OPS["session/read"].result.parse(read.result)).toMatchObject({ session: ids.secondSession, turns: [{ user: ["Read the fixture"], replies: ["Fixture reply"] }] });

    // The turn above was produced by the real Bridge from echo's hooks and transcript, and read back from the store.
    const bridged = await client.call({ op: "session/read", params: { session, latest: true }, sessionId });
    if (!bridged.ok) throw new Error(`bridged read refused: ${bridged.error.name}`);
    expect(OPS["session/read"].result.parse(bridged.result)).toMatchObject({ session, turns: [{ user: ["From the real bridge"], replies: ["From the real bridge reply"] }] });
    const screen = await client.call({ op: "session/read", params: { session, screen: true }, sessionId });
    if (!screen.ok) throw new Error(`screen read refused: ${screen.error.name}`);
    expect(OPS["session/read"].result.parse(screen.result).screen?.lines).toContain("before-disconnect");
  });
});
