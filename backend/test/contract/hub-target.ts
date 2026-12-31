// The real hub as a contract target: `HubApp` over a migrated PGlite with the shared fixtures, a clock that only
// moves when the suite says, and in-memory connections. ABP frames go through the real gateway into the real
// aggregator; the trace of what the gateway let through is taken at that seam. Run it from the repository root:
//   COVE_CONTRACT_TARGET=backend/test/contract/hub-target.ts bun --conditions=source test backend/test/contract

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InitializeResultSchema, isJsonObject, parseJson, utf8Decode } from "@agent-bridge/protocol";
import { FrameDecoder, FrameKind } from "@agent-bridge/wire";
import { HubApp, type HubAppOptions } from "../../src/hub/app.js";
import { BackupService } from "../../src/hub/backup/service.js";
import { LocalAttachmentStore } from "../../src/hub/files/store.js";
import type { Upstream } from "../../src/hub/gateway/transport.js";
import { HelloResultSchema } from "../../src/ops/index.js";
import { SecretBox } from "../../src/platform/crypto.js";
import { runDetached } from "../../src/shared/detached.js";
import { openSchemaDatabase, type TestDatabase } from "../db/database.js";
import { backupSources, FakeScheduler, fixtureRandom, MemoryTarget, testMasterKey, unusedAttachmentStore, unusedFsBlobStore } from "../hub/support/fakes.js";
import { type ContractPeer, type ContractTarget, type RpcParams, readResult, rpc } from "./case.js";
import { type Actor, type Block, clientRelease, ids, now, type Seed } from "./fixtures.js";
import { hello, initialize } from "./gateway.js";
import { clientSecret, fixtureNodes, HUB_VERSION, seedHub, seedModelService, seedVariant, wireActors } from "./hub-fixture.js";
import { cliAnswer, clientPeer, FakeNode, taskPeer } from "./hub-peers.js";
import { contractPlugins, seedPlugins, startPlugins } from "./hub-plugins.js";
import { connectFixtureNode, pendingFixture } from "./hub-session-node.js";
import type { ContractRegistration } from "./suite.js";
import { firstResources, linuxResources } from "./topic-fixtures.js";

/** Records the ABP requests the gateway passes on to the aggregator. */
function tracing(forwarded: { method: string; params: RpcParams }[]): (inner: Upstream) => Upstream {
  return (inner) => {
    const decoders = new Map<string, FrameDecoder>();
    return {
      open: (conn, sink) => inner.open(conn, sink),
      close: (conn) => inner.close(conn),
      send(conn, bytes) {
        const decoder = decoders.get(conn) ?? new FrameDecoder();
        decoders.set(conn, decoder);
        for (const frame of decoder.push(bytes).frames) {
          if (frame.kind !== FrameKind.Rpc) continue;
          const parsed = parseJson(utf8Decode(frame.payload));
          if (!parsed.ok || !isJsonObject(parsed.value) || typeof parsed.value.method !== "string") continue;
          const params = parsed.value.params;
          forwarded.push({ method: parsed.value.method, params: isJsonObject(params) || Array.isArray(params) ? params : {} });
        }
        return inner.send(conn, bytes);
      },
    };
  };
}

async function handshake(peer: ContractPeer): Promise<void> {
  const call = rpc(peer);
  readResult(await call("initialize", initialize), InitializeResultSchema);
  readResult(await call("_cove/hello", hello), HelloResultSchema);
}

async function startTarget(seed: Seed, block: Block | undefined, resources: AsyncDisposableStack, openStandard?: () => Promise<TestDatabase>): Promise<Omit<ContractTarget, "close">> {
  // The empty variant omits sessions; all other variants start from the standard rows.
  const fromTemplate = openStandard !== undefined && !(seed.kind === "variant" && seed.variant === "empty");
  const { db } = resources.use(await (fromTemplate ? openStandard() : openSchemaDatabase()));
  if (fromTemplate) await seedVariant(db, seed);
  else await seedHub(db, seed);
  const randomBytes = fixtureRandom();
  if (block === "B6") await seedModelService(db, seed, new SecretBox(testMasterKey, randomBytes));
  let nowMs = Date.parse(now);
  let epoch = 1;
  let nextId = 1;
  const files = block === "B4" || block === "B10" ? await mkdtemp(join(tmpdir(), "cove-contract-files-")) : undefined;
  if (files !== undefined) resources.defer(() => rm(files, { recursive: true, force: true }));
  const attachmentStore = files === undefined ? unusedAttachmentStore : new LocalAttachmentStore(files);
  const scheduler = new FakeScheduler(() => nowMs);
  const forwarded: { method: string; params: RpcParams }[] = [];
  const clock = { now: () => new Date(nowMs) };
  let taken: string | undefined;
  const newId = () => {
    const id = taken ?? `0190a8f0-0000-7000-9000-${(nextId++).toString(16).padStart(12, "0")}`;
    taken = undefined;
    return id;
  };
  const plugins = block === "B10" && files !== undefined ? contractPlugins(join(files, "plugins")) : undefined;
  if (plugins && files !== undefined) await seedPlugins(db, seed, new SecretBox(testMasterKey, randomBytes), plugins, files);
  const target = new MemoryTarget();
  const backups = new BackupService({
    db,
    clock,
    newId,
    randomBytes: (count) => new Uint8Array(count).fill(5),
    sources: backupSources,
    targetFor: () => target,
    localOffset: () => 0,
    migrationBackupPath: "/tmp/backups",
    identity: async (recorded) => ({ hub_id: ids.hub, hub_version: HUB_VERSION, schema_fingerprint: recorded ?? "fp" }),
    onChanged: () => runDetached("backup_changed", app.gateway.publisher.domain()),
  });
  const options = (): HubAppOptions => ({
    db,
    clock,
    scheduler,
    newId,
    randomBytes,
    masterKey: testMasterKey,
    hub: { id: ids.hub, version: HUB_VERSION, install: "direct", addrs: ["127.0.0.1:47600"], fingerprint: `${"A".repeat(43)}=` },
    epoch: epoch++,
    minClient: { desktop: "1.0.0", ios: "1.0.0" },
    update: { releases: { clientRelease, readFile: async () => undefined } },
    backups,
    attachmentStore,
    fsBlobStore: unusedFsBlobStore,
    dirWritable: async () => true,
    plugins,
    wrapUpstream: tracing(forwarded),
  });
  resources.defer(() => backups.settled());
  let app = await HubApp.start(options());
  resources.defer(() => app.close());
  if (plugins)
    await startPlugins(app, (id) => {
      taken = id;
    });
  if (seed.kind === "variant" && seed.variant === "in_flight_launch") {
    app.launches.add({ id: ids.launch, device: ids.personalDevice, subdir: "docs", service: null, refs: [] });
  }
  const nodes = new Map(fixtureNodes.map((n) => [n.device, new FakeNode(() => app, n.device, n.host)]));
  for (const fake of nodes.values()) resources.defer(() => fake.setConnected(false));
  // `open()` runs after `start()` moved `resources` into the returned target, so peers keep their own stack.
  const peers = resources.use(new AsyncDisposableStack());
  const node = (device: string): FakeNode => {
    const found = nodes.get(device);
    if (found === undefined) throw new Error(`no fixture node on ${device}`);
    return found;
  };
  if (block === "B4" || block === "B6" || block === "B10") await connectFixtureNode(app, node(ids.personalDevice), { seed, time: clock, generateId: newId, block });
  const emitPending =
    seed.kind === "variant" && seed.variant === "notify_pending" ? await pendingFixture(app, node(ids.personalDevice), { seed, time: clock, generateId: newId, block: "B9" }) : undefined;
  if (seed.kind === "request_recovery") await node(ids.personalDevice).setConnected(true);
  if (seed.kind === "topic" && seed.topic === "device_resources") {
    await node(ids.personalDevice).send({ type: "resources", sample: firstResources });
    await node(ids.linuxDevice).send({ type: "resources", sample: linuxResources });
  }

  const openWire = async (actor: Actor): Promise<ContractPeer> => {
    const entry = wireActors[actor];
    if (entry === undefined) throw new Error(`${actor} does not connect over /abp`);
    const upgrade = new Request("https://contract.invalid/abp", { headers: { authorization: `Bearer ${clientSecret(actor)}`, connection: "Upgrade", upgrade: "websocket" } });
    const routed = await app.http.handle(upgrade, "127.0.0.1");
    if (routed.kind !== "upgrade" || routed.upgrade.kind !== "client") throw new Error(`the hub refused the fixture credential of ${actor}`);
    const { client, device } = routed.upgrade.client;
    return clientPeer(app, { kind: "client", client, device }, routed.upgrade.client_kind);
  };
  const openCli = (identity: Parameters<FakeNode["cli"]>[0], device: string = ids.personalDevice): ContractPeer => ({
    exchange: async (packet) => cliAnswer(packet.id, await node(device).cli(identity, packet.method.replace(/^_cove\//, ""), packet.params)),
    drain: () => [],
    close: async () => undefined,
  });

  return {
    async open(actor, mode) {
      let peer: ContractPeer;
      if (actor === "owner_task") peer = taskPeer(app, { kind: "task", task: ids.task, run: ids.taskRun });
      else if (actor === "owner_cli") peer = openCli({ kind: "device" });
      else if (actor === "owner_agent") peer = openCli({ kind: "session", session: ids.session });
      else peer = await openWire(actor);
      peers.defer(() => peer.close());
      if (wireActors[actor] !== undefined && mode !== "raw") await handshake(peer);
      return peer;
    },
    ...(emitPending && { emitPending }),
    async sendNode(device, message) {
      const target = node(device);
      await target.send(message);
      if (message.type === "launch_params") return target.waitFor("launch_params_result");
    },
    nodeControl: (device) => node(device),
    async http(request) {
      const routed = await app.http.handle(request, "127.0.0.1");
      if (routed.kind === "upgrade") throw new Error("a successful upgrade uses the in-memory transport");
      return routed.response;
    },
    credential: async (actor) => clientSecret(actor),
    async advance(at) {
      nowMs = at;
      scheduler.runDue();
      await app.idle();
    },
    takeForwarded: () => forwarded.splice(0),
    async restartHub() {
      for (const n of nodes.values()) await n.setConnected(false);
      await app.close();
      app = await HubApp.start(options());
    },
  };
}

export function hubTarget(openStandard?: () => Promise<TestDatabase>): ContractRegistration {
  return {
    name: "real hub",
    scope: {
      blocks: [
        { block: "B1", milestones: ["M1"] },
        { block: "B3", milestones: ["M1"] },
        { block: "B4", milestones: ["M1", "M8", "M9"] },
        { block: "B5", milestones: ["M1"] },
        { block: "B6", milestones: ["M6"] },
        { block: "B8", milestones: ["M4"] },
        { block: "B9", milestones: ["M2"] },
        { block: "B10", milestones: ["M5"] },
      ],
    },
    async start(seed: Seed, block?: Block): Promise<ContractTarget> {
      await using startup = new AsyncDisposableStack();
      const target = await startTarget(seed, block, startup, openStandard);
      const resources = startup.move();
      return { ...target, close: () => resources.disposeAsync() };
    },
  };
}

export default hubTarget();
