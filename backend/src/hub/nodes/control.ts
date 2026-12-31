// One node's control connection on `/node` (docs/architecture/api.md §6): the handshake, what the node reports
// (resources, agents, workspaces, its outbox), the commands it forwards (`cli_call`), and its answers to the hub's
// requests.
//
// Two lanes (docs/architecture/boundary.md “Message ordering on the node control connection”):
// - State the node reports and events it pushes (resources, agents, workspaces, outbox, update state, file changes,
//   login hints) are applied one after another, in the order the node sent them: a later full report must not take
//   effect before an earlier one.
// - Requests and answers to the hub's own requests (`op_call_result`,
//   `request_status_result`) run beside that lane, each on its own. A `cli_call` that waits (a session being created
//   on this same node, a command that itself needs an `op_call` from the node) must not hold up the `launch_params`
//   or the answer it is waiting for. They start after the reports received before them, so they see that state.
import { type JsonObject, type JsonValue, parseJson } from "@agent-bridge/protocol";
import { isCliAbpMethod, opMethod } from "../../ops/index.js";
import { HUB_REQUESTS, type HubToNode, NODE_REQUESTS, type NodeToHub, NodeToHubSchema } from "../../ops/node-control.js";
import type { SecretBox } from "../../platform/crypto.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { NODE_PROTOCOL_MAX, NODE_PROTOCOL_MIN } from "../../shared/constants.js";
import { type Logger, noopLogger } from "../../shared/log.js";
import { replaceAgents } from "../db/repos/agents.js";
import { nodeConnected, nodeDisconnected, nodeHostOf } from "../db/repos/nodes.js";
import { archivedSessionsOnDevice } from "../db/repos/sessions.js";
import { replaceWorkspaces } from "../db/repos/workspaces.js";
import type { ResourceBoard } from "../devices/resources.js";
import { isOpName } from "../gateway/calls.js";
import { errorData } from "../gateway/frames.js";
import type { CliCalled, CliReply } from "../gateway/gateway.js";
import type { Principal } from "../gateway/policy/index.js";
import type { Publisher } from "../gateway/publish.js";
import type { LoginHintPayload } from "../handlers/agent-setup.js";
import { type Effects, type HubIdentity, jsonObject } from "../handlers/context.js";
import type { UpdateHandlerDeps } from "../handlers/updates.js";
import { onNodeConnectedUpdates, onNodeUpdateStatus } from "../handlers/updates.js";
import { hubAddresses } from "../routes.js";
import { type LaunchParamsDeps, launchParams } from "../sessions/launch-params.js";
import type { InFlightLaunches } from "../sessions/launches.js";
import { mainHint } from "../topics/hint.js";
import type { NodeIdentity } from "./authenticate.js";
import { cliPrincipal } from "./cli.js";
import { type ControlSink, type NodeRegistry, OnlineNode } from "./registry.js";

type Hello = Extract<NodeToHub, { type: "hello" }>;
type Request = Extract<NodeToHub, { type: keyof typeof NODE_REQUESTS }>;

/** What the control connection reports to the rest of the hub: resource samples, a device, its workspaces. */
export type ControlPublisher = Pick<Publisher, "resources" | "devices" | "worktrees">;

export interface ControlDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly hub: HubIdentity;
  readonly topicsEnabled?: boolean;
  readonly onHostAddresses?: ((hosts: string[]) => Promise<void>) | undefined;
  readonly registry: NodeRegistry;
  readonly resources: ResourceBoard;
  readonly publisher: ControlPublisher;
  /** Launches the hub has stamped and not yet recorded, for `launch_params`. */
  readonly launches: InFlightLaunches;
  readonly secretBox: SecretBox;
  /** Whether sessions get the plugins' tools: some plugin has one. */
  readonly pluginParams?: LaunchParamsDeps["pluginParams"];
  /** Runs an operation through the same gateway as client requests. */
  readonly callCli: (principal: Principal, op: string, params: JsonValue, isOpen: () => boolean, requestId: string) => Promise<CliCalled>;
  /** Pushes and closes what an operation changed. */
  readonly applyEffects: (effects: Effects | undefined) => Promise<void>;
  /** The node is reachable again (the aggregator connects to its host now) or gone. */
  readonly updateDeps?: UpdateHandlerDeps;
  readonly updateReady?: Promise<void>;
  readonly online: (node: OnlineNode, name: string) => Promise<void>;
  readonly offline: (node: OnlineNode) => Promise<void>;
  readonly agentSetup?: {
    readonly hint: (device: string, hint: LoginHintPayload) => void;
    readonly disconnected: (device: string) => void;
  };
  readonly files?: {
    readonly changed: (device: string, watch: string, paths: readonly string[]) => void;
    readonly disconnected: (device: string) => void;
  };
  readonly log?: Logger;
}

/**
 * Messages that may run beside the ordered lane: requests from the node, and the node's answers to the hub's own
 * requests. Taken from the schema's request tables, so a request added there does not land on the ordered lane.
 */
const CONCURRENT = new Set([...Object.keys(NODE_REQUESTS), ...Object.keys(HUB_REQUESTS).map((type) => `${type}_result`)]);

export class NodeControl {
  readonly #deps: ControlDeps;
  readonly #id: NodeIdentity;
  readonly #sink: ControlSink;
  readonly #log: Logger;
  #node: OnlineNode | undefined;
  /** The ordered lane: node reports and events, applied in the order they arrived. */
  #ordered: Promise<void> = Promise.resolve();

  constructor(deps: ControlDeps, identity: NodeIdentity, sink: ControlSink) {
    this.#deps = deps;
    this.#id = identity;
    this.#sink = sink;
    this.#log = (deps.log ?? noopLogger).child({ device: identity.device });
  }

  /** One text frame from the node; resolves once it has been handled (a request, when it has its answer). */
  receive(text: string): Promise<void> {
    const message = this.#parse(text);
    if (message === undefined) return Promise.resolve();
    if (!CONCURRENT.has(message.type)) return this.#enqueue(message);
    // Requests and answers run beside the ordered lane, after the reports that arrived before them: a waiting
    // `cli_call` does not hold up the connection, and what the node reported earlier is already applied.
    return this.#ordered.then(() => this.#dispatch(message)).catch((error: unknown) => this.#failed(error));
  }

  /**
   * The node was removed from the domain while connected: it is told, its connection closes, and the hub forgets it
   * now rather than when the socket reports the close. Nothing when it is not connected through this control.
   */
  async remove(): Promise<void> {
    if (this.#node === undefined) return;
    this.#send({ type: "node_removed" });
    this.#sink.close("node_removed");
    await this.closed();
  }

  /** The connection ended. Requests still running are let go by detaching the node, not waited for. */
  closed(): Promise<void> {
    const next = this.#ordered.then(() => this.#closed());
    this.#ordered = next.catch(() => undefined);
    return this.#ordered;
  }

  async #closed(): Promise<void> {
    const node = this.#node;
    this.#node = undefined;
    const registry = this.#deps.registry;
    if (node === undefined) return;
    this.#log.info("node_control_disconnected");
    if (registry.get(node.device) !== node) return;
    const detached = registry.detach(node);
    this.#deps.files?.disconnected(node.device);
    this.#deps.agentSetup?.disconnected(node.device);
    if (!(await detached)) return;
    this.#deps.resources.forget(node.device);
    await nodeDisconnected(this.#deps.db, node.device, this.#deps.clock.now());
    await this.#deps.offline(node);
  }

  /** Parses one frame; a frame this hub cannot read is only logged, never answered. */
  #parse(text: string): NodeToHub | undefined {
    const raw = parseJson(text);
    const parsed = raw.ok ? NodeToHubSchema.safeParse(raw.value) : undefined;
    if (parsed?.success !== true) {
      this.#log.warn("node_message_invalid");
      return undefined;
    }
    return parsed.data;
  }

  #enqueue(message: NodeToHub): Promise<void> {
    const next = this.#ordered.then(() => this.#dispatch(message));
    this.#ordered = next.catch((error: unknown) => this.#failed(error));
    return this.#ordered;
  }

  #failed(error: unknown): void {
    this.#log.error("node_message_failed", { error: error instanceof Error ? error.message : String(error) });
  }

  async #dispatch(message: NodeToHub): Promise<void> {
    if (this.#node === undefined) {
      // Before the handshake only `hello` counts; anything else arrived on a connection that never became a node.
      if (message.type === "hello") await this.#hello(message);
      return;
    }
    await this.#message(this.#node, message);
  }

  #send(message: HubToNode): void {
    this.#sink.send(JSON.stringify(message));
  }

  async #hello(hello: Hello): Promise<void> {
    await this.#deps.updateReady;
    const { db, clock, hub, registry } = this.#deps;
    if (hello.protocol.max < NODE_PROTOCOL_MIN) {
      this.#send({ type: "node_outdated", min_version: hub.version });
      return this.#sink.close("node_outdated");
    }
    if (hello.protocol.min > NODE_PROTOCOL_MAX) return this.#sink.close("hub_outdated");
    // Removed after this connection was let in (the device row can stay, its clients still in use): told now.
    const row = await nodeHostOf(db, this.#id.device);
    if (row === undefined || row.removed) {
      this.#send({ type: "node_removed" });
      return this.#sink.close("node_removed");
    }
    const protocol = Math.min(hello.protocol.max, NODE_PROTOCOL_MAX);
    const facts = {
      version: hello.node_version,
      protocol,
      install: hello.install === "docker" ? ("docker" as const) : ("direct" as const),
      platform: hello.platform,
      arch: hello.arch,
      os_version: hello.os_version,
      model: hello.model,
    };
    await db.transaction((tx) => nodeConnected(tx, this.#id.device, facts, clock.now()));
    const node = new OnlineNode(this.#id.device, this.#id.host, this.#sink, this.#id.dockerHost, protocol);
    node.topicHomes = hello.topic_homes === true;
    this.#node = node;
    const replaced = registry.attach(node);
    this.#log.info("node_control_connected");
    if (replaced !== undefined) {
      this.#deps.files?.disconnected(node.device);
      this.#deps.agentSetup?.disconnected(node.device);
      replaced.close("replaced");
    }
    const welcome = {
      protocol,
      device_id: node.device,
      device_name: row.name,
      host_id: node.host,
      hub_version: hub.version,
      ...hubAddresses(hub),
      ...(this.#deps.onHostAddresses && { report_host_addresses: true as const }),
      resources_interval_s: this.#deps.resources.intervalS,
    };
    node.send({ type: "welcome", ...welcome });
    if (replaced !== undefined) await registry.retire(replaced);
    await registry.reconcile(node);
    await this.#deps.online(node, row.name);
    if (this.#deps.updateDeps) {
      const update = await onNodeConnectedUpdates(this.#deps.updateDeps, { device_id: node.device, version: hello.node_version, platform: hello.platform, arch: hello.arch }, this.#deps.applyEffects);
      if (update) node.send(update);
    }
  }

  async #message(node: OnlineNode, message: NodeToHub): Promise<void> {
    const { db, clock, publisher } = this.#deps;
    switch (message.type) {
      case "host_addresses":
        if (this.#deps.registry.get(node.device) === node) await this.#deps.onHostAddresses?.(message.hosts);
        return;
      case "resources":
        return publisher.resources(this.#deps.resources.record(node.device, message.sample));
      case "agent_files":
        this.#deps.registry.reportAgentFiles(node, message.files);
        return publisher.devices([node.device]);
      case "login_keychain":
        node.loginKeychain = message.check;
        return publisher.devices([node.device]);
      case "agents_probed":
        await db.transaction((tx) => replaceAgents(tx, node.device, message.agents, clock.now()));
        node.agents = message.agents;
        return publisher.devices([node.device]);
      case "worktrees": {
        const diff = await db.transaction((tx) => replaceWorkspaces(tx, node.device, message.workspaces, clock.now()));
        return publisher.worktrees(node.device, diff.upserts, diff.removes);
      }
      case "outbox_state":
        if (node.outboxError === message.error) return;
        node.outboxError = message.error;
        return publisher.devices([node.device]);
      case "update_status":
        if (this.#deps.registry.get(node.device) !== node) return;
        if (this.#deps.updateDeps) {
          const status = await onNodeUpdateStatus(this.#deps.updateDeps, node.device, message);
          if (status.effects.devices) Object.assign(node, { update: message.state, updateError: message.error });
          return this.#deps.applyEffects(status.effects);
        }
        Object.assign(node, { update: message.state, updateError: message.error });
        return publisher.devices([node.device]);
      case "op_call_result":
        return this.#deps.registry.answered(node, message.id, message.ok ? { ok: true, result: message.result } : { ok: false, error: jsonObject(message.error) });
      case "request_status_result":
        if (message.ok) await this.#deps.registry.settle(node, message.id, message.result.requests);
        return;
      case "launch_params":
      case "archived_sessions":
      case "cli_call":
        return this.#request(node, message);
      case "fs_changed":
        if (this.#deps.registry.get(node.device) === node) this.#deps.files?.changed(node.device, message.watch, message.paths);
        return;
      case "login_hint": {
        const { type: _type, ...hint } = message;
        if (this.#deps.registry.get(node.device) === node) this.#deps.agentSetup?.hint(node.device, hint);
        return;
      }
      case "hello":
        return;
    }
  }

  async #request(node: OnlineNode, request: Request): Promise<void> {
    const isOpen = () => this.#deps.registry.get(node.device) === node;
    if (!isOpen()) return this.#reply(request, { ok: false, error: errorData("forbidden") });
    if (request.type === "archived_sessions") {
      const archived = await archivedSessionsOnDevice(this.#deps.db, node.device, request.sessions);
      if (isOpen()) this.#reply(request, { ok: true, result: { archived } });
      return;
    }
    if (request.type === "launch_params") {
      const out = await launchParams(this.#deps, node.device, { session: request.session, launch_id: request.launch_id });
      if (!isOpen()) return;
      return this.#reply(request, out.ok ? { ok: true, result: jsonObject(out.value) } : { ok: false, error: errorData(out.error, out.data) });
    }
    if (request.op === "topic/hint" && request.identity.kind === "session") {
      const hint = this.#deps.topicsEnabled ? await mainHint(this.#deps.db, this.#deps.launches, node.device, request.identity.session) : undefined;
      if (isOpen()) this.#reply(request, { ok: true, result: hint ? { hint } : {} });
      return;
    }
    return this.#cli(node, request, isOpen);
  }

  async #cli(node: OnlineNode, request: Extract<Request, { type: "cli_call" }>, isOpen: () => boolean) {
    const principal = await cliPrincipal(this.#deps.db, node.device, request.identity);
    if (!isOpen()) return;
    if (principal === undefined) return this.#reply(request, { ok: false, error: errorData("forbidden") });
    const { reply, effects } = await this.#deps.callCli(principal, request.op, request.params, isOpen, request.id);
    if (isOpen()) this.#reply(request, reply);
    const op = isOpName(request.op) ? opMethod(request.op) : isCliAbpMethod(request.op) ? request.op : undefined;
    this.#log.debug("cli_call", { op, ok: reply.ok, request_id: request.id, ...(principal.kind === "agent" ? { session: principal.session } : {}) });
    await this.#deps.applyEffects(effects);
  }

  #reply(request: Request, reply: CliReply): void {
    const type = `${request.type}_result` as const;
    const frame: JsonObject = { type, id: request.id, ...reply };
    this.#sink.send(JSON.stringify(frame));
  }
}
