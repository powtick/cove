// Downstream node fixture for B4 and B6 contracts, using a real Bridge. Dedicated acceptance suites also use
// the real NodeRuntime; this fixture substitutes process, Git and filesystem I/O.
import claude, { TESTED_VERSIONS } from "@agent-bridge/adapter-claude-code";
import echo from "@agent-bridge/adapter-echo";
import { Bridge, BridgeEngine, ShippedStore } from "@agent-bridge/bridge";
import { MemoryOutbox } from "@agent-bridge/conformance";
import { type JsonValue, JsonValueSchema, knownEvent, utf8Encode } from "@agent-bridge/protocol";

import type { HubApp } from "../../src/hub/app.js";
import { OPS } from "../../src/ops/index.js";
import type { HubToNode, NodeToHub } from "../../src/ops/node-control.js";
import type { Clock } from "../../src/shared/clock.js";
import { runDetached } from "../../src/shared/detached.js";
import { AgentSetupParamsSchema, WorktreeDiscardParamsSchema } from "../../src/shared/schemas/node.js";
import { agent, ids, manualOnlyAgent, modelAgent, path, type Seed } from "./fixtures.js";
import type { FakeNode } from "./hub-peers.js";
import { workspace } from "./topic-fixtures.js";

type Call = Extract<HubToNode, { type: "op_call" }>;
type Answer = Extract<NodeToHub, { type: "op_call_result" }>;

class FixtureNodeOps {
  readonly #worktrees = [...workspace.worktrees, { id: ids.idleWorktree, name: "idle", path: `${path.repo}.worktrees/idle`, branch: "idle", main: false, live_sessions: 0 }];
  readonly #ledger = new Map<string, Answer>();
  #next = 0;

  constructor(
    private readonly node: FakeNode,
    private readonly dirty: boolean,
    /** Whether a worktree it makes is written in before the hub asks to take it back. */
    private readonly touched: boolean,
  ) {}

  async call(request: Call): Promise<void> {
    const { id, request_id: key } = request;
    const remembered = key === undefined ? undefined : this.#ledger.get(key);
    if (remembered !== undefined) return this.node.send({ ...remembered, id });
    const ok = (result: JsonValue): Answer => ({ type: "op_call_result", id, ok: true, result });
    const fail = (name: string, extra: Record<string, JsonValue> = {}): Answer => ({ type: "op_call_result", id, ok: false, error: { name, retryable: false, ...extra } });
    let reply: Answer;
    switch (request.op) {
      case "worktree/create": {
        const { name, branch: wanted = {} } = OPS["worktree/create"].params.parse(request.params);
        const branch = "existing" in wanted ? wanted.existing : (wanted.new ?? name ?? "");
        const holder = this.#worktrees.find((tree) => tree.branch === branch);
        if (holder !== undefined) {
          reply = "existing" in wanted ? fail("branch_checked_out", { worktree: JsonValueSchema.parse(holder) }) : fail("branch_exists", { branch });
        } else {
          const worktree = { id: `fixture-worktree-${++this.#next}`, name: name ?? String(this.#next), path: `${path.repo}.worktrees/${name ?? this.#next}`, branch, main: false, live_sessions: 0 };
          this.#worktrees.push(worktree);
          await this.#report();
          reply = ok({ worktree });
        }
        break;
      }
      case "worktree/discard": {
        const step = WorktreeDiscardParamsSchema.parse(request.params).made_by;
        const made = this.#ledger.get(step);
        const answer = made?.ok === true ? OPS["worktree/create"].result.safeParse(made.result) : undefined;
        const index = answer?.success === true ? this.#worktrees.findIndex((tree) => tree.id === answer.data.worktree.id) : -1;
        if (this.touched || index < 0) reply = ok({ discarded: false });
        else {
          this.#worktrees.splice(index, 1);
          this.#ledger.delete(step);
          await this.#report();
          reply = ok({ discarded: true });
        }
        break;
      }
      case "worktree/remove": {
        const { worktree, force } = OPS["worktree/remove"].params.parse(request.params);
        const index = this.#worktrees.findIndex((tree) => tree.id === worktree);
        const found = this.#worktrees[index];
        if (found === undefined) reply = fail("not_found");
        else if (found.main) reply = fail("is_main_worktree");
        else if (this.dirty && !force) reply = fail("uncommitted_changes", { files: 1 });
        else {
          this.#worktrees.splice(index, 1);
          await this.#report();
          reply = ok({});
        }
        break;
      }
      case "repo/move": {
        const moved = OPS["repo/move"].params.parse(request.params);
        reply = moved.workspace === workspace.id && (moved.before === undefined || moved.before === workspace.id) ? ok({}) : fail("not_found");
        break;
      }
      case "repo/remove": {
        const removed = OPS["repo/remove"].params.parse(request.params);
        if (removed.workspace !== ids.plainWorkspace) reply = fail("not_found");
        else {
          await this.#report();
          reply = ok({});
        }
        break;
      }
      case "repo/branches": {
        const { query, after, limit } = OPS["repo/branches"].params.parse(request.params);
        const branches = this.#worktrees
          .flatMap((tree) => (tree.branch === undefined ? [] : [{ name: tree.branch, worktree: tree.id }]))
          .filter((branch) => query === undefined || branch.name.includes(query))
          .sort((a, b) => a.name.localeCompare(b.name));
        const start = after === undefined ? 0 : branches.findIndex((branch) => branch.name > after);
        const items = start < 0 ? [] : branches.slice(start, start + (limit ?? branches.length));
        const last = items.at(-1);
        reply = ok({ items, ...(last !== undefined && start + items.length < branches.length ? { next: last.name } : {}) });
        break;
      }
      case "agent/setup": {
        const setup = AgentSetupParamsSchema.parse(request.params);
        if (setup.session === undefined) throw new Error("the hub did not assign a temporary terminal id");
        // Only the downstream command is substituted. The hub still checks the caller, records the row and replies.
        reply = setup.kind === "install" && setup.agent === manualOnlyAgent ? fail("not_installable") : ok({ session: setup.session });
        break;
      }
      case "fs/search": {
        const query = OPS["fs/search"].params.parse(request.params).query.toLowerCase();
        reply = ok({ items: path.file.toLowerCase().includes(query) ? [{ path: path.file, kind: "file" }] : [] });
        break;
      }
      case "session/open":
        reply = ok({});
        break;
      default:
        throw new Error(`B4 fixture got unexpected node operation ${request.op}`);
    }
    if (key !== undefined) this.#ledger.set(key, reply);
    await this.node.send(reply);
  }

  #report(): Promise<void> {
    return this.node.send({ type: "worktrees", workspaces: [{ ...workspace, worktrees: [...this.#worktrees] }] });
  }
}

interface FixtureOptions {
  readonly seed: Seed;
  readonly time: Clock;
  readonly generateId: () => string;
  readonly block: "B4" | "B6" | "B9" | "B10";
}

export async function connectFixtureNode(app: HubApp, node: FakeNode, { seed, time, generateId, block }: FixtureOptions) {
  const host = { id: ids.personalHost, name: "Contract fixture node" };
  const bridgeAgent = block === "B6" ? modelAgent : agent;
  const version = block === "B6" ? TESTED_VERSIONS[0] : "1.0.0";
  const clock = { now: () => time.now().getTime() };
  const failLaunch = seed.kind === "variant" && (seed.variant === "launch_fails_in_untouched_worktree" || seed.variant === "launch_fails_in_touched_worktree");
  const shipped = await ShippedStore.open(new MemoryOutbox(), { host: host.id, clock });
  const bridgeReady = Promise.withResolvers<void>();
  const storeReady = Promise.withResolvers<void>();
  const worktrees = new FixtureNodeOps(node, seed.kind === "variant" && seed.variant === "dirty_worktree", seed.kind === "variant" && seed.variant === "launch_fails_in_touched_worktree");
  const engine = new BridgeEngine({
    server: { name: "B4 fixture bridge" },
    host,
    home: path.home,
    hook_token: "b4-hook-fixture",
    adapters: block === "B6" ? [claude] : [echo],
    lifecycle: { agents: [{ id: bridgeAgent, ...(version === undefined ? {} : { version }), ...(failLaunch ? { unavailable: { reasons: ["not_installed"] } } : {}) }] },
    ids: { session: generateId },
  });
  const bridge = new Bridge(engine, {
    store: shipped,
    clock,
    fs: { read: async () => undefined, stat: async () => undefined, write: async () => undefined },
    clients: {
      send: (link, bytes) => app.links.received(link, bytes),
      close: (link) => runDetached("b4_bridge_closed", app.links.ended(link, "closed")),
    },
    launcher: {
      launch: async () => ({ ok: true, terminal: { writable: true, cols: 80, rows: 24, screen: true } }),
      stop: () => undefined,
    },
  });
  node.onFrame((frame) => {
    if (frame.type === "op_call") {
      runDetached("b4_fixture_io", worktrees.call(frame));
      return;
    }
    if (frame.type !== "link_open") return;
    const { link } = frame;
    // The hub may write as soon as it accepts. Open the bridge before delivering those bytes.
    const opened = frame.kind === "bridge" ? bridge.onClientConnected(link) : Promise.resolve();
    let inbound = opened;
    if (
      !app.acceptLink({ device: node.device, host: host.id }, link, {
        send(bytes) {
          inbound = inbound.then(async () => {
            if (frame.kind === "bridge") await bridge.onClientBytes(link, bytes);
            else {
              shipped.received(bytes);
              if (shipped.linked) storeReady.resolve();
            }
          });
          runDetached("b4_fixture_link", inbound, (_task, error) => {
            bridgeReady.reject(error);
            storeReady.reject(error);
          });
        },
        close() {
          if (frame.kind === "store") shipped.disconnected();
          else
            runDetached(
              "b4_bridge_disconnect",
              inbound.then(() => bridge.onClientClosed(link)),
            );
        },
      })
    )
      throw new Error("hub refused a link it requested from the B4 fixture");
    if (frame.kind === "bridge") bridgeReady.resolve(opened);
    else shipped.connected((bytes) => app.links.received(link, bytes));
  });
  await node.setConnected(true);
  await Promise.all([bridgeReady.promise, storeReady.promise]);
  await app.idle();

  if (block !== "B9" && block !== "B10" && (seed.kind !== "variant" || seed.variant !== "empty")) {
    await bridge.openSession({
      id: ids.archivedSession,
      agent: bridgeAgent,
      ...(version === undefined ? {} : { agent_version: version }),
      source: "terminal",
      run: "old-fixture-run",
      native_id: block === "B6" ? "4150c9d4-8885-470a-93b2-2b63a93e1e13" : "fixture-native-session",
      workspace: { id: ids.mainWorktree, name: workspace.repo?.name ?? workspace.name, branch: "main" },
    });
    await bridge.closeSession(ids.archivedSession, "exited");
    await app.idle();
  }
  return { bridge, store: shipped };
}

/** The echo bridge assigns the actual occurrence and holds the permission until a real client answers. */
export async function pendingFixture(app: HubApp, node: FakeNode, options: FixtureOptions) {
  const { bridge, store } = await connectFixtureNode(app, node, options);
  async function emitPending(session: string, id: string) {
    await bridge.openSession({ id: session, agent, agent_version: "1.0.0", source: "terminal", run: session, terminal: { writable: true, cols: 80, rows: 24, screen: true } });
    runDetached(
      "fixture_permission",
      bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event: "PermissionRequest", id, tool: "fixture", session_id: session }))).then(() => undefined),
    );
    await bridge.idle();
    const head = await store.head(session);
    const events = await store.readEvents(session, head.epoch);
    await app.idle();
    for (const env of events) {
      const e = knownEvent(env.event);
      if (e?.type === "interaction_opened" && e.interaction.id === id) return e.interaction.occurrence;
    }
    throw new Error("missing upstream interaction");
  }
  await emitPending(ids.session, "first-permission");
  return emitPending;
}
