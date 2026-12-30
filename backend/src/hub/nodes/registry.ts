// The nodes connected to this hub over `/node` (docs/architecture/api.md §6): who is online, what the hub holds
// about them only while it runs, and the requests in flight to each. Handing a node work (`op_call`) goes through
// here: a call with a request id is marked dispatched before it is sent, and when the node drops before answering it
// becomes `unknown` (never replayed); when the node is back the hub asks it what became of those (`request_status`).
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";
import type { HubToNode } from "../../ops/node-control.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { NODE_PROTOCOL_MAX } from "../../shared/constants.js";
import type { AgentFileStatus, DeviceAgent, LoginKeychain, OutboxError, UpdateTargetState } from "../../shared/schemas/device.js";
import { markDispatched, markUnknown, type Settled, settleFromNode, unknownFor } from "../db/repos/requests.js";
import type { NodeLive } from "../devices/view.js";
import { type CallRequest, jsonObject, type NodeAnswer, type NodeCalls, type NodeOp } from "../handlers/context.js";

/** Where a node's control messages go: one JSON text message per frame. */
export interface ControlSink {
  send(text: string): void;
  close(reason: string): void;
}

/** A node's answer to one of the hub's requests. */
export type NodeReply = { readonly ok: true; readonly result: JsonValue } | { readonly ok: false; readonly error: JsonObject };

/** One entry of a `request_status_result`. */
export interface StatusEntry {
  readonly request_id: string;
  readonly state: "done" | "failed";
  readonly result?: JsonValue | undefined;
  readonly error?: object | undefined;
}

interface Waiting {
  readonly request?: CallRequest | undefined;
  readonly resolve: (answer: NodeAnswer) => void;
}

/** One node's control connection, while it is open. */
export class OnlineNode {
  readonly device: string;
  readonly host: string;
  readonly dockerHost: boolean;
  readonly protocol: number;
  #sink: ControlSink;
  readonly waiting = new Map<string, Waiting>();
  /** `request_status` queries sent, by message id. */
  readonly queries = new Set<string>();
  agents?: DeviceAgent[];
  loginKeychain?: LoginKeychain;
  update?: UpdateTargetState | undefined;
  updateError?: string | undefined;
  outboxError?: OutboxError | undefined;

  constructor(device: string, host: string, sink: ControlSink, dockerHost = false, protocol = NODE_PROTOCOL_MAX) {
    this.device = device;
    this.host = host;
    this.dockerHost = dockerHost;
    this.protocol = protocol;
    this.#sink = sink;
  }

  owns(sink: ControlSink): boolean {
    return this.#sink === sink;
  }

  /** The same running node changed routes. Keep its pending replies, host links and device state. */
  moveTo(sink: ControlSink): void {
    const previous = this.#sink;
    this.#sink = sink;
    previous.close("replaced");
  }

  send(message: HubToNode): void {
    this.#sink.send(JSON.stringify(message));
  }

  close(reason: string): void {
    this.#sink.close(reason);
  }
}

export interface RegistryOptions {
  readonly db: SqlDatabase;
  readonly clock: Clock;
}

export class NodeRegistry implements NodeCalls {
  readonly #db: SqlDatabase;
  readonly #clock: Clock;
  readonly #online = new Map<string, OnlineNode>();
  readonly #agentFiles = new Map<string, AgentFileStatus[]>();
  readonly #seen = new Map<string, string>();
  #nextId = 1;

  constructor(options: RegistryOptions) {
    this.#db = options.db;
    this.#clock = options.clock;
  }

  /** A node finished its handshake; a connection it still had open is replaced. */
  attach(node: OnlineNode): OnlineNode | undefined {
    const before = this.#online.get(node.device);
    this.#online.set(node.device, node);
    this.#seen.set(node.device, this.#clock.now().toISOString());
    return before;
  }

  /** The node's connection ended: what it had not answered is lost, and requests with an id are now `unknown`. */
  async detach(node: OnlineNode): Promise<boolean> {
    if (this.#online.get(node.device) !== node) return false;
    this.#online.delete(node.device);
    this.#seen.set(node.device, this.#clock.now().toISOString());
    await this.retire(node);
    return true;
  }

  /** Settle outstanding calls even if the old control socket was already replaced. */
  async retire(node: OnlineNode): Promise<void> {
    const waiting = [...node.waiting.values()];
    node.waiting.clear();
    for (const w of waiting) {
      if (w.request !== undefined) await markUnknown(this.#db, w.request.scope, w.request.request_id, this.#clock.now());
      w.resolve({ kind: "lost" });
    }
  }

  get(device: string): OnlineNode | undefined {
    return this.#online.get(device);
  }

  byHost(host: string): OnlineNode | undefined {
    for (const node of this.#online.values()) if (node.host === host) return node;
    return undefined;
  }

  all(): readonly OnlineNode[] {
    return [...this.#online.values()];
  }

  reportAgentFiles(node: OnlineNode, files: AgentFileStatus[]): void {
    if (this.#online.get(node.device) === node) this.#agentFiles.set(node.device, files);
  }

  /** What `LiveState.node` gives the device views. */
  live(device: string): Omit<NodeLive, "resources"> | undefined {
    const node = this.#online.get(device);
    const seen = this.#seen.get(device);
    const files = this.#agentFiles.get(device);
    const info = files === undefined ? {} : { agent_files: files };
    if (node === undefined) return seen === undefined ? undefined : { ...info, online: false, last_seen_at: seen };
    return { ...info, agents: node.agents, online: true, last_seen_at: seen, update: node.update, update_error: node.updateError, outbox_error: node.outboxError, login_keychain: node.loginKeychain };
  }

  async call(device: string, op: NodeOp, params: JsonValue, request?: CallRequest): Promise<NodeAnswer> {
    const node = this.#online.get(device);
    if (node === undefined) return { kind: "unreachable" };
    if (request !== undefined) await markDispatched(this.#db, request.scope, request.request_id, device, this.#clock.now());
    // The node may have dropped while the request was marked.
    if (this.#online.get(device) !== node) {
      if (request !== undefined) await markUnknown(this.#db, request.scope, request.request_id, this.#clock.now());
      return { kind: "lost" };
    }
    const id = this.#messageId();
    return new Promise<NodeAnswer>((resolve) => {
      node.waiting.set(id, { request, resolve });
      node.send({ type: "op_call", id, op, params, ...(request === undefined ? {} : { request_id: request.request_id }) });
    });
  }

  /** `op_call_result`: the answer of a call still waiting. */
  answered(node: OnlineNode, id: string, reply: NodeReply): void {
    const waiting = node.waiting.get(id);
    if (waiting === undefined) return;
    node.waiting.delete(id);
    if (reply.ok) waiting.resolve({ kind: "ok", result: reply.result });
    else waiting.resolve({ kind: "error", name: typeof reply.error.name === "string" ? reply.error.name : "internal", data: reply.error });
  }

  /** After the handshake: asks the node about the requests whose result the hub lost. */
  async reconcile(node: OnlineNode): Promise<void> {
    const ids = await unknownFor(this.#db, node.device);
    if (ids.length === 0) return;
    const id = this.#messageId();
    node.queries.add(id);
    node.send({ type: "request_status", id, request_ids: ids });
  }

  /** `request_status_result`: settles what the node remembers; the rest stays `unknown`. */
  async settle(node: OnlineNode, id: string, requests: readonly StatusEntry[]): Promise<void> {
    if (!node.queries.delete(id)) return;
    for (const r of requests) {
      const outcome: Settled = r.state === "done" ? { ok: true, result: r.result ?? {} } : { ok: false, error: r.error === undefined ? { name: "internal" } : jsonObject(r.error) };
      await settleFromNode(this.#db, node.device, r.request_id, outcome, this.#clock.now());
    }
  }

  /** Tells every connected node something (`resources_rate`, `addrs_changed`). */
  broadcast(message: HubToNode): void {
    for (const node of this.#online.values()) node.send(message);
  }

  #messageId(): string {
    return `h-${this.#nextId++}`;
  }
}
