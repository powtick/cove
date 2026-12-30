// The `/node` control connection's two lanes (docs/architecture/boundary.md “Message ordering on the node control connection”): reports
// are applied in order, and a request that waits does not hold up the rest of the connection.
import { afterEach, describe, expect, test } from "bun:test";
import { type JsonValue, parseJson } from "@agent-bridge/protocol";

import { ResourceBoard } from "../../../src/hub/devices/resources.js";
import type { CliCalled } from "../../../src/hub/gateway/gateway.js";
import type { Principal } from "../../../src/hub/gateway/policy/index.js";
import type { Effects } from "../../../src/hub/handlers/context.js";
import { type ControlPublisher, NodeControl } from "../../../src/hub/nodes/control.js";
import { type ControlSink, NodeRegistry } from "../../../src/hub/nodes/registry.js";
import { InFlightLaunches } from "../../../src/hub/sessions/launches.js";
import { type HubToNode, HubToNodeSchema, type NodeToHub } from "../../../src/ops/node-control.js";
import { SecretBox } from "../../../src/platform/crypto.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import type { Clock } from "../../../src/shared/clock.js";
import { NODE_PROTOCOL_MAX, NODE_PROTOCOL_MIN } from "../../../src/shared/constants.js";
import { ids, later, now, path, standard } from "../../contract/fixtures.js";
import { seedHub } from "../../contract/hub-fixture.js";
import { FakeNode } from "../../contract/hub-peers.js";
import { firstResources } from "../../contract/topic-fixtures.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { flushMicrotasks } from "../../node/helpers.js";
import { startTestApp } from "../support/app.js";
import { fixtureRandom, testMasterKey } from "../support/fakes.js";

const clock: Clock = { now: () => new Date(now) };

const hello: NodeToHub = {
  type: "hello",
  protocol: { min: NODE_PROTOCOL_MIN, max: NODE_PROTOCOL_MAX },
  node_version: "9.0.0",
  hostname: "fixture",
  platform: "macos",
  arch: "arm64",
  os_version: "15.0",
  install: "direct",
};

interface Harness {
  readonly control: NodeControl;
  readonly registry: NodeRegistry;
  readonly frames: HubToNode[];
  readonly launches: InFlightLaunches;
  /** The publisher's resource reports, by `sampled_at`, in the order they started. */
  readonly started: string[];
  /** The same reports, in the order they finished. */
  readonly applied: string[];
  /** Lets the held first report go. */
  readonly releaseFirstReport: () => void;
}

interface Options {
  readonly callCli: (principal: Principal, op: string, params: JsonValue) => Promise<CliCalled>;
  /** Hold the first resource report until the test lets it go. */
  readonly holdFirstReport?: boolean;
  readonly registry?: NodeRegistry;
  readonly disconnected?: (device: string) => void;
}

function harness(db: SqlDatabase, options: Options): Harness {
  const registry = options.registry ?? new NodeRegistry({ db, clock });
  const launches = new InFlightLaunches(clock);
  const frames: HubToNode[] = [];
  const started: string[] = [];
  const applied: string[] = [];
  let release: (() => void) | undefined;
  let holding = options.holdFirstReport === true;
  const publisher: ControlPublisher = {
    resources: async (samples) => {
      const at = Object.values(samples).map((sample) => sample.sampled_at);
      started.push(...at);
      if (holding && at.includes(now)) {
        holding = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      applied.push(...at);
    },
    devices: async () => undefined,
    worktrees: async () => undefined,
  };
  const sink: ControlSink = {
    send: (text) => {
      const parsed = parseJson(text);
      if (parsed.ok) frames.push(HubToNodeSchema.parse(parsed.value));
    },
    close: () => undefined,
  };
  const control = new NodeControl(
    {
      db,
      clock,
      hub: { id: ids.hub, version: "9.0.0", install: "direct", addrs: ["127.0.0.1:47600"], fingerprint: `${"A".repeat(43)}=` },
      registry,
      files: { changed: () => undefined, disconnected: options.disconnected ?? (() => undefined) },
      resources: new ResourceBoard(),
      publisher,
      launches,
      secretBox: new SecretBox(testMasterKey, fixtureRandom()),
      callCli: options.callCli,
      applyEffects: async (_effects: Effects | undefined) => undefined,
      online: async () => undefined,
      offline: async () => undefined,
    },
    { device: ids.personalDevice, host: ids.personalHost },
    sink,
  );
  return {
    control,
    registry,
    frames,
    launches,
    started,
    applied,
    releaseFirstReport: () => release?.(),
  };
}

let database: TestDatabase | undefined;

afterEach(async () => {
  await database?.close();
  database = undefined;
});

describe("the control connection's lanes", () => {
  test("LAN handoff preserves the same node and its file transfers when the retired socket closes", async () => {
    database = await openSchemaDatabase({ localOnly: true });
    await seedHub(database.db, standard);
    const disconnected: string[] = [];
    const options: Options = {
      callCli: async () => ({ reply: { ok: true, result: {} } }),
      disconnected: (device) => disconnected.push(device),
    };
    const relay = harness(database.db, options);
    await relay.control.receive(JSON.stringify(hello));
    const node = relay.registry.get(ids.personalDevice)!;
    node.queries.add("outstanding");
    const lan = harness(database.db, { ...options, registry: relay.registry });
    await lan.control.receive(JSON.stringify({ ...hello, lan_handoff: true }));
    await relay.control.closed();
    expect(lan.frames[0]).toMatchObject({ type: "welcome", lan_handoff: true });
    expect(lan.registry.get(ids.personalDevice)).toBe(node);
    expect(node.queries.has("outstanding")).toBe(true);
    expect(disconnected).toEqual([]);
    node.send({ type: "resources_rate", interval_s: 10 });
    expect(lan.frames.at(-1)?.type).toBe("resources_rate");
    expect(relay.frames).toHaveLength(1);
    await lan.control.closed();
    expect(disconnected).toEqual([ids.personalDevice]);
  });

  test("a waiting cli_call does not hold back launch_params: it is answered while the call still waits", async () => {
    database = await openSchemaDatabase({ localOnly: true });
    await seedHub(database.db, standard);
    const blocked = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const h = harness(database.db, {
      callCli: async () => {
        started.resolve();
        await blocked.promise;
        return { reply: { ok: true, result: {} } };
      },
    });
    // A launch in flight to this node: `launch_params` then needs no database.
    h.launches.add({ id: ids.launch, device: ids.personalDevice, subdir: null, service: null, refs: [] });
    await h.control.receive(JSON.stringify(hello));

    const called = h.control.receive(JSON.stringify({ type: "cli_call", id: "cli-1", identity: { kind: "session", session: ids.session }, op: "session/list", params: {} } satisfies NodeToHub));
    await started.promise;
    const asked = h.control.receive(JSON.stringify({ type: "launch_params", id: "launch-1", session: ids.session, launch_id: ids.launch } satisfies NodeToHub));
    const replies = () => h.frames.filter((f) => f.type === "launch_params_result" || f.type === "cli_call_result").map((f) => f.type);
    await asked;
    expect(replies()).toEqual(["launch_params_result"]);
    blocked.resolve();
    await called;
    expect(replies()).toEqual(["launch_params_result", "cli_call_result"]);
    expect(h.frames.find((f) => f.type === "launch_params_result")).toMatchObject({ ok: true, result: { env: {} } });
  });

  test("an update a node makes on its own is reported with its reason, which goes with the next report", async () => {
    database = await openSchemaDatabase({ localOnly: true });
    await seedHub(database.db, standard);
    const { control, registry } = harness(database.db, { callCli: () => Promise.reject(new Error("no call expected")) });
    await control.receive(JSON.stringify(hello));
    const report = async (status: object) => {
      await control.receive(JSON.stringify({ type: "update_status", version: "9.1.0", ...status }));
      const { update, update_error } = registry.live(ids.personalDevice) ?? {};
      return { update, update_error };
    };
    expect(await report({ state: "failed", error: "download_failed" })).toEqual({ update: "failed", update_error: "download_failed" });
    expect(await report({ state: "updating" })).toEqual({ update: "updating", update_error: undefined });
  });

  test("reports that replace what the hub holds are still applied in the order the node sent them", async () => {
    database = await openSchemaDatabase({ localOnly: true });
    await seedHub(database.db, standard);
    const h = harness(database.db, { callCli: async () => ({ reply: { ok: true, result: {} } }), holdFirstReport: true });
    await h.control.receive(JSON.stringify(hello));

    const first = h.control.receive(JSON.stringify({ type: "resources", sample: firstResources } satisfies NodeToHub));
    await flushMicrotasks(24);
    const second = h.control.receive(JSON.stringify({ type: "resources", sample: { ...firstResources, sampled_at: later } } satisfies NodeToHub));
    await flushMicrotasks(24);
    // The first report is still being applied; the second must not even start before it is done.
    expect(h.started).toEqual([now]);
    expect(h.applied).toEqual([]);
    h.releaseFirstReport();
    await Promise.all([first, second]);
    expect(h.started).toEqual([now, later]);
    expect(h.applied).toEqual([now, later]);
  });

  test("a cli_call that itself needs an op_call answer from the same node completes", async () => {
    database = await openSchemaDatabase({ localOnly: true });
    const app = await startTestApp(database.db);
    try {
      const node = new FakeNode(() => app, ids.personalDevice, ids.personalHost);
      await node.setConnected(true);
      const called = node.cli({ kind: "session", session: ids.session }, "worktree/create", { request_id: ids.request, workspace: ids.workspace, name: "nested", branch: { new: "fix/nested" } });
      const asked = await node.waitFor("op_call");
      expect(asked).toMatchObject({ type: "op_call", op: "worktree/create" });
      const worktree = { id: ids.idleWorktree, name: "idle", path: `${path.repo}.worktrees/idle`, branch: "idle", main: false, live_sessions: 0 };
      await node.send({ type: "op_call_result", id: (asked as { id: string }).id, ok: true, result: { worktree } });
      expect(await called).toMatchObject({ type: "cli_call_result", ok: true, result: { worktree } });
    } finally {
      await app.close();
    }
  });

  test("cli_call refuses App-only ABP methods and a caller identity from another node", async () => {
    database = await openSchemaDatabase({ localOnly: true });
    const app = await startTestApp(database.db);
    try {
      const node = new FakeNode(() => app, ids.personalDevice, ids.personalHost);
      await node.setConnected(true);
      const caller = { kind: "session", session: ids.session } as const;
      expect(await node.cli(caller, "terminal/attach", { session: ids.session })).toMatchObject({ ok: false, error: { name: "method_not_found" } });
      expect(await node.cli({ kind: "session", session: ids.otherSession }, "session/interrupt", { session: ids.session })).toMatchObject({ ok: false, error: { name: "forbidden" } });
    } finally {
      await app.close();
    }
  });
});
