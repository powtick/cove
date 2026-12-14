// The node and hub are unmodified. Only their WebSocket/Unix transport and host I/O are substituted.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { rawContentDecoder } from "@agent-bridge/bridge";
import { InitializeResultSchema, utf8Encode } from "@agent-bridge/protocol";
import { HubApp, type HubAppOptions } from "../../src/hub/app.js";
import { LocalFsBlobStore } from "../../src/hub/files/fs-blob-store.js";
import { LocalAttachmentStore } from "../../src/hub/files/store.js";
import { NodeRuntime, type NodeRuntimeOptions } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import type { TerminalHost } from "../../src/node/terminal-hosts/host.js";
import { HelloResultSchema } from "../../src/ops/index.js";
import { type HubToNode, HubToNodeSchema, type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import type { TimerHandle } from "../../src/platform/clock.js";
import type { NodeHttpClient } from "../../src/platform/http.js";
import type { CommandRunner } from "../../src/platform/process.js";
import type { WsDialer, WsDialOptions } from "../../src/platform/socket.js";
import type { FsWatchFactory } from "../../src/platform/watch.js";
import { DEFAULT_AGENT_ADAPTERS } from "../../src/shared/agent-adapters.js";
import { DEFAULT_PORT, NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { createLogger, type Logger } from "../../src/shared/log.js";
import { readResult } from "../contract/case.js";
import { type Actor, ids, now } from "../contract/fixtures.js";
import { hello, initialize } from "../contract/gateway.js";
import { hubDatabaseTemplate } from "../contract/hub-database.js";
import { clientSecret, HUB_VERSION, nodeSecret } from "../contract/hub-fixture.js";
import { clientPeer } from "../contract/hub-peers.js";
import { subscriber } from "../contract/topics.js";
import type { TestDatabase } from "../db/database.js";
import { fixtureRandom, testMasterKey } from "../hub/support/fakes.js";
import { createFakeWsPair, createFixtureCove, FakeClock, FakeScheduler, FakeUnixTransport } from "./helpers.js";
import { type FakeProgram, type FakeStartRequest, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const ADDR = `https://contract.invalid:${DEFAULT_PORT}`;
const FINGERPRINT = `${"A".repeat(43)}=`;
const databaseTemplate = await hubDatabaseTemplate({ localOnly: true });
const PEER_ADDRESS = "127.0.0.1";
export const probeAgent = "echo";

/** Passes the real frames unchanged, with completion signals for assertions on the other end. */
class NodeWire implements WsDialer {
  readonly up: NodeToHub[] = [];
  readonly down: HubToNode[] = [];
  beforeNodeFrame?: (device: string, frame: NodeToHub) => Promise<void> | undefined;

  readonly #work = new Set<Promise<void>>();
  readonly #listeners = new Set<() => void>();
  #error: Error | undefined;

  constructor(private readonly getHub: () => HubApp | undefined) {}

  track(work: Promise<unknown>): void {
    const settled: Promise<void> = work.then(
      () => this.#finished(settled),
      (error: unknown) => {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        this.#finished(settled);
      },
    );
    this.#work.add(settled);
  }

  #finished(work: Promise<void>): void {
    this.#work.delete(work);
    this.#changed();
  }

  fail(error: Error): void {
    this.#error ??= error;
    this.#changed();
  }

  async settled(): Promise<void> {
    while (this.#work.size > 0) await Promise.all(this.#work);
    if (this.#error !== undefined) throw this.#error;
  }

  waitFor(ready: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.#error === undefined && !ready()) return;
        this.#listeners.delete(check);
        if (this.#error === undefined) resolve();
        else reject(this.#error);
      };
      this.#listeners.add(check);
      check();
    });
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  async dial(options: WsDialOptions) {
    const hub = this.getHub();
    if (hub === undefined) throw new Error("hub is stopped");
    const request = new Request(options.url.replace(/^wss:/, "https:"), {
      headers: { authorization: `Bearer ${options.bearerToken}`, upgrade: "websocket" },
    });
    const route = await hub.http.handle(request, PEER_ADDRESS);
    if (route.kind !== "upgrade") throw new Error(`hub refused node transport with HTTP ${route.response.status}`);
    const pair = createFakeWsPair(options);
    if (route.upgrade.kind === "node") {
      const identity = route.upgrade.node;
      const control = hub.nodeControl(identity, {
        send: (text) => {
          this.down.push(HubToNodeSchema.parse(JSON.parse(text)));
          pair.server.sendText(text);
          this.#changed();
        },
        close: (reason) => pair.server.close(1000, reason),
      });
      pair.server.onText((text) => {
        const frame = NodeToHubSchema.parse(JSON.parse(text));
        this.up.push(frame);
        const held = this.beforeNodeFrame?.(identity.device, frame);
        this.track(held === undefined ? control.receive(text) : held.then(() => control.receive(text)));
      });
      pair.server.onClose(() => this.track(control.closed()));
      return pair.client;
    }

    if (route.upgrade.kind === "node_removed") {
      // As the server does: say so and close. The node reads it once it listens.
      const removed: HubToNode = { type: "node_removed" };
      return {
        ...pair.client,
        onText: (listener: (text: string) => void) => {
          const off = pair.client.onText(listener);
          this.down.push(removed);
          pair.server.sendText(JSON.stringify(removed));
          pair.server.close(1000, "node_removed");
          this.#changed();
          return off;
        },
      };
    }

    if (route.upgrade.kind !== "link") throw new Error("unexpected node upgrade");
    const { link, node } = route.upgrade;
    let received = Promise.resolve();
    pair.server.onBinary((bytes) => {
      received = received.then(() => hub.links.received(link, bytes));
      this.track(received);
    });
    pair.server.onClose(({ reason }) => this.track(received.then(() => hub.links.ended(link, reason ?? "closed"))));

    // A socket retains bytes sent during accept until the node's listener is registered.
    const buffered: Uint8Array[] = [];
    let listening = false;
    const deliver = (bytes: Uint8Array) => {
      pair.server.sendBinary(bytes);
      this.#changed();
    };
    if (
      !hub.acceptLink(node, link, {
        send: (bytes) => {
          if (listening) deliver(bytes);
          else buffered.push(new Uint8Array(bytes));
        },
        close: (reason) => pair.server.close(1000, reason),
      })
    )
      throw new Error("hub rejected its requested link");
    return {
      ...pair.client,
      onBinary: (listener: (bytes: Uint8Array) => void) => {
        const off = pair.client.onBinary(listener);
        listening = true;
        for (const bytes of buffered.splice(0)) deliver(bytes);
        this.#changed();
        return off;
      },
    };
  }
}

interface StartNodeOptions {
  readonly version?: string;
  readonly update?: Pick<NodeRuntimeOptions, "selfBin" | "releasePublicKeyPem" | "releasePlatform" | "releaseArch" | "probeUpdateBinary" | "onRestartForUpdate">;
  /** The node's own identity; its credential is the seeded one unless given (a node that joined again). */
  readonly identity?: { readonly device: string; readonly host: string; readonly credential?: string };
  readonly configure?: (node: NodeRuntime) => Promise<void>;
  readonly wrapTerminalHost?: (host: FakeTerminalHost) => TerminalHost;
  readonly beforeSpawn?: (request: FakeStartRequest) => Promise<void> | void;
  readonly runner?: CommandRunner;
  readonly adapters?: NodeRuntimeOptions["adapters"];
  readonly catalog?: NodeRuntimeOptions["catalog"];

  readonly makePty?: (request: FakeStartRequest) => FakeProgram;
  readonly httpClient?: NodeHttpClient;
  readonly watchFactory?: FsWatchFactory;
  readonly log?: Logger;
}

export class RealHubNodeFixture {
  readonly clock = new FakeClock(Date.parse(now));
  readonly scheduler = new FakeScheduler(this.clock);
  readonly unix = new FakeUnixTransport();
  readonly wire = new NodeWire(() => this.#hub);
  readonly paths: ReturnType<typeof createNodePaths>;
  readonly homeDir: string;
  readonly selfBin: string;
  readonly attachmentStore: LocalAttachmentStore;
  readonly #runtimes: NodeRuntime[] = [];
  readonly #daemon: FakeTerminalDaemon;
  readonly #ptyOutput = new Set<(bytes: Uint8Array) => void>();
  readonly #ptyExit = new Map<string, (exit: { readonly exitCode?: number; readonly signal?: string }) => void>();
  readonly #startOptions: StartNodeOptions[] = [];
  #hub: HubApp | undefined;
  #tick: TimerHandle | undefined;
  #epoch = 0;
  #nextId = 0;
  #samples = 0;

  probeVersion = "1.0.0";
  launchedSession: string | undefined;

  private constructor(
    private readonly database: TestDatabase,
    private readonly root: string,
  ) {
    this.paths = createNodePaths(join(root, "node"));
    this.homeDir = join(root, "home");
    this.selfBin = createFixtureCove(root);
    this.attachmentStore = new LocalAttachmentStore(join(root, "hub-files"));
    this.#daemon = new FakeTerminalDaemon({ spawn: (request) => this.#spawnProgram(request) });
  }

  static async create(): Promise<RealHubNodeFixture> {
    const db = await databaseTemplate.open();
    // Git reports physical paths, including when the host temp directory has a symlink ancestor.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "cove-node-hub-")));
    const fixture = new RealHubNodeFixture(db, root);
    try {
      mkdirSync(fixture.homeDir);
      await new IdentityStore(fixture.paths.identityFile).save({
        format: 1,
        device_id: ids.personalDevice,
        host_id: ids.personalHost,
        credential: nodeSecret(ids.personalDevice),
        hub: { id: ids.hub, addrs: [new URL(ADDR).host], fingerprint: FINGERPRINT },
      });
      return fixture;
    } catch (error) {
      await fixture.close();
      throw error;
    }
  }

  get db() {
    return this.database.db;
  }

  get terminalCount(): number {
    return this.#daemon.terminals.size;
  }

  readonly #log = createLogger({
    now: () => this.clock.now(),
    minLevel: "error",
    write: (line) => this.wire.fail(new Error(line)),
  });

  readonly #random = fixtureRandom();

  async startHub(log: Logger = this.#log, options: { version?: string; update?: NonNullable<HubAppOptions["update"]> } = {}): Promise<void> {
    const hub = await HubApp.start({
      ...(options.update && { update: options.update }),
      contentDecoder: rawContentDecoder([echo, ...DEFAULT_AGENT_ADAPTERS]),
      db: this.db,
      clock: { now: () => new Date(this.clock.now()) },
      scheduler: this.scheduler,
      newId: () => `0190a8f0-0000-7000-9000-${(++this.#nextId).toString(16).padStart(12, "0")}`,
      randomBytes: this.#random,
      masterKey: testMasterKey,
      hub: { id: ids.hub, version: options.version ?? HUB_VERSION, install: "direct", addrs: [new URL(ADDR).host], fingerprint: FINGERPRINT },
      epoch: ++this.#epoch,
      minClient: { desktop: "1.0.0", ios: "1.0.0" },
      attachmentStore: this.attachmentStore,
      fsBlobStore: new LocalFsBlobStore(this.root),
      backups: {
        start: async () => {
          throw new Error("backup is not part of the B2 fixture");
        },
      },
      dirWritable: async () => false,
      log,
    });
    this.#hub = hub;
    this.#tick = this.scheduler.scheduleEvery(() => this.wire.track(hub.tick()), NODE_TICK_INTERVAL_MS);
  }

  async stopHub(): Promise<void> {
    this.#tick?.cancel();
    const hub = this.#hub;
    this.#hub = undefined;
    await hub?.close();
    await this.wire.settled();
  }

  get hub(): HubApp {
    if (this.#hub === undefined) throw new Error("hub is stopped");
    return this.#hub;
  }

  async http(request: Request): Promise<Response> {
    const routed = await this.hub.http.handle(request, PEER_ADDRESS);
    if (routed.kind === "upgrade") throw new Error("the fixture HTTP transport does not upgrade sockets");
    return routed.response;
  }

  async openOwner() {
    return this.openClient("owner");
  }

  async openClient(actor: Extract<Actor, "owner" | "recipient" | "phone">, capabilities: Record<string, Record<string, never>> = {}) {
    const hub = this.hub;
    const request = new Request(`${ADDR}/abp`, { headers: { authorization: `Bearer ${clientSecret(actor)}`, upgrade: "websocket" } });
    const route = await hub.http.handle(request, PEER_ADDRESS);
    if (route.kind !== "upgrade" || route.upgrade.kind !== "client") throw new Error("hub refused the client upgrade");
    const client = subscriber(await clientPeer(hub, { kind: "client", ...route.upgrade.client }, route.upgrade.client_kind));
    readResult(await client.call("initialize", { ...initialize, capabilities }), InitializeResultSchema);
    readResult(await client.call("_cove/hello", { ...hello, client: { ...hello.client, kind: route.upgrade.client_kind } }), HelloResultSchema);
    return client;
  }

  async startNode(options: StartNodeOptions = {}): Promise<NodeRuntime> {
    this.#startOptions.push(options);
    const identity = options.identity;
    const paths = identity === undefined ? this.paths : createNodePaths(join(this.root, identity.device));
    if (identity !== undefined) {
      await new IdentityStore(paths.identityFile).save({
        format: 1,
        device_id: identity.device,
        host_id: identity.host,
        credential: identity.credential ?? nodeSecret(identity.device),
        hub: { id: ids.hub, addrs: [new URL(ADDR).host], fingerprint: FINGERPRINT },
      });
    }
    const host = new FakeTerminalHost(this.#daemon);
    const runtime = await NodeRuntime.create({
      nodeDir: paths.root,
      homeDir: this.homeDir,
      nodeVersion: options.version ?? HUB_VERSION,
      ...options.update,
      clock: this.clock,
      scheduler: this.scheduler,
      wsDialer: this.wire,
      unixTransport: this.unix,
      selfCommand: [this.selfBin],

      adapters: options.adapters ?? [echo],
      catalog: options.catalog ?? { [probeAgent]: { id: probeAgent, name: "Echo", binary: probeAgent, versionArgs: ["--version"], installable: false } },
      log: options.log ?? this.#log,
      checkpointEvery: 2,
      terminalHost: options.wrapTerminalHost?.(host) ?? host,
      commandRunner: {
        exec: async (program, args, opts) => {
          if (program === probeAgent) return { exitCode: 0, stdout: `${probeAgent} ${this.probeVersion}`, stderr: "" };
          return options.runner?.exec(program, args, opts) ?? { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
        },
      },
      ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
      httpClient: options.httpClient ?? {
        download: async () => {
          throw new Error("the fixture does not make external HTTP requests");
        },
      },
      statsReader: {
        read: async () => ({
          cpuCores: [{ busy: ++this.#samples * 30, total: this.#samples * 100 }],
          load: [0.5, 0.4, 0.3],
          memoryUsedBytes: 100,
          memoryTotalBytes: 200,
          disk: { usedBytes: 1000, totalBytes: 5000, freeBytes: 4000 },
          uptimeSeconds: 100 + this.#samples,
        }),
      },
      readFacts: async () => ({ node_version: options.version ?? HUB_VERSION, hostname: "fixture", platform: "macos", arch: "arm64", os_version: "27.2", install: "direct" }),
    });
    this.#runtimes.push(runtime);
    await options.configure?.(runtime);
    await runtime.start();
    return runtime;
  }

  waitForLinks(node: NodeRuntime): Promise<void> {
    return this.wire.waitFor(() => node.control.connected && node.links.activeCount === 2 && node.store.linked && node.store.unacknowledged === 0);
  }

  emitTerminal(line: string): void {
    for (const listener of this.#ptyOutput) listener(utf8Encode(`${line}\r\n`));
  }

  exitTerminal(session: string): void {
    const exit = this.#ptyExit.get(session);
    if (!exit) throw new Error("the fixture session has no program");
    exit({ exitCode: 0 });
  }

  async #spawnProgram(request: FakeStartRequest): Promise<FakeProgram> {
    const options = [...this.#startOptions].reverse().find((item) => item.beforeSpawn !== undefined || item.makePty !== undefined);
    await options?.beforeSpawn?.(request);
    this.launchedSession = request.env.ABP_SESSION_ID;
    return options?.makePty?.(request) ?? this.#pty(request.session);
  }

  #pty(session: string | undefined): FakeProgram {
    const key = session ?? "unknown";
    return {
      write: () => undefined,
      resize: () => undefined,
      kill: () => undefined,
      onData: (listener) => {
        this.#ptyOutput.add(listener);
        return () => {
          this.#ptyOutput.delete(listener);
        };
      },
      onExit: (listener) => {
        this.#ptyExit.set(key, listener);
        return () => {
          this.#ptyExit.delete(key);
        };
      },
      close: () => undefined,
    };
  }

  async close(): Promise<void> {
    try {
      for (const node of this.#runtimes.reverse()) await node.stop();
      await this.stopHub();
    } finally {
      try {
        await this.database.close();
      } finally {
        rmSync(this.root, { recursive: true, force: true });
      }
    }
  }
}
