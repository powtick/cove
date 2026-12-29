// In-memory ends of the real hub's connections for the contract target: a client on `/abp` (raw ABP frames through
// the gateway), a fake node on `/node` (JSON control messages through the hub's control entry), and the scheduled
// task entry. Nothing here answers for the hub: replies are the frames the hub produced.
import { isJsonObject, type JsonObject, type JsonValue, parseJson, utf8Decode } from "@agent-bridge/protocol";
import { encodeFrame, encodeRpc, FrameDecoder, FrameKind, request } from "@agent-bridge/wire";

import type { HubApp } from "../../src/hub/app.js";
import { isOpName } from "../../src/hub/gateway/calls.js";
import { errorFrame, resultFrame } from "../../src/hub/gateway/frames.js";
import type { Principal } from "../../src/hub/gateway/policy/index.js";
import { jsonObject } from "../../src/hub/handlers/context.js";
import { COVE_PREFIX, isErrorName, type OpName } from "../../src/ops/index.js";
import { type HubToNode, HubToNodeSchema, type NodeToHub } from "../../src/ops/node-control.js";
import { NODE_PROTOCOL_MAX, NODE_PROTOCOL_MIN } from "../../src/shared/constants.js";
import type { ContractNodeControl, ContractPeer, RpcRequest } from "./case.js";

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface NoticeWaiter {
  readonly matches: (message: unknown) => boolean;
  resolve(): void;
  reject(error: Error): void;
}

/** Decodes RPC frames: answers go to whoever waits for that id, the rest is kept for `drain`. */
class Inbox {
  readonly #decoder = new FrameDecoder();
  readonly #waiting = new Map<number, Pending>();
  readonly #answered = new Map<number, unknown>();
  readonly #notices = new Set<NoticeWaiter>();
  readonly messages: unknown[] = [];

  push(bytes: Uint8Array): void {
    const decoded = this.#decoder.push(bytes);
    if (decoded.error) throw new Error(`the hub sent bad framing: ${decoded.error.kind}`);
    for (const frame of decoded.frames) {
      if (frame.kind !== FrameKind.Rpc) continue;
      const parsed = parseJson(utf8Decode(frame.payload));
      if (!parsed.ok || !isJsonObject(parsed.value)) throw new Error("the hub sent a non-object RPC frame");
      const id = parsed.value.id;
      if (typeof id !== "number") {
        this.messages.push(parsed.value);
        for (const notice of this.#notices) {
          if (!notice.matches(parsed.value)) continue;
          this.#notices.delete(notice);
          notice.resolve();
        }
        continue;
      }
      const pending = this.#waiting.get(id);
      if (pending === undefined) this.#answered.set(id, parsed.value);
      else {
        this.#waiting.delete(id);
        pending.resolve(parsed.value);
      }
    }
  }

  answer(id: number): Promise<unknown> {
    if (this.#answered.has(id)) {
      const value = this.#answered.get(id);
      this.#answered.delete(id);
      return Promise.resolve(value);
    }
    return new Promise((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
  }

  waitForNotice(matches: NoticeWaiter["matches"]): Promise<void> {
    if (this.messages.some(matches)) return Promise.resolve();
    return new Promise((resolve, reject) => this.#notices.add({ matches, resolve, reject }));
  }

  closed(): void {
    for (const pending of this.#waiting.values()) pending.reject(new Error("the hub closed the connection before answering"));
    this.#waiting.clear();
    for (const notice of this.#notices) notice.reject(new Error("the hub closed the connection before sending the expected notification"));
    this.#notices.clear();
  }
}

let nextConnection = 1;

/** A client connection the hub accepted on `/abp`: frames go through `Gateway.receive`, answers come back raw. */
export async function clientPeer(app: HubApp, principal: Extract<Principal, { kind: "client" }>, kind: "desktop" | "ios"): Promise<ContractPeer> {
  const inbox = new Inbox();
  const id = `contract-${nextConnection++}`;
  let open = true;
  await app.gateway.connect({ id, principal, client_kind: kind }, { send: (bytes) => inbox.push(bytes), close: () => inbox.closed() });
  return {
    async exchange(packet: RpcRequest) {
      const answer = inbox.answer(packet.id);
      await app.gateway.receive(id, encodeRpc(request(packet.id, packet.method, packet.params)));
      await app.gateway.flushed(id);
      return answer;
    },
    terminalInput: (channel, bytes) => app.gateway.receive(id, encodeFrame(FrameKind.TerminalInput, channel, bytes)),
    drain: () => inbox.messages.splice(0),
    waitForNotice: (matches) => inbox.waitForNotice(matches),
    async close() {
      if (!open) return;
      open = false;
      await app.gateway.disconnect(id);
    },
  };
}

/** An operation answer as the wire would carry it, from the frame the gateway would have sent. */
function wireAnswer(id: number, outcome: { readonly ok: true; readonly value: JsonValue } | { readonly ok: false; readonly error: string; readonly data?: JsonObject | undefined }): unknown {
  const inbox = new Inbox();
  inbox.push(outcome.ok ? resultFrame(id, outcome.value) : errorFrame(id, outcome.error, outcome.data));
  return inbox.answer(id);
}

function opName(method: string): OpName | undefined {
  const name = method.startsWith(COVE_PREFIX) ? method.slice(COVE_PREFIX.length) : undefined;
  return name !== undefined && isOpName(name) ? name : undefined;
}

/** A scheduled task's run: the same operation entry the task runner uses, with the task's own caller. */
export function taskPeer(app: HubApp, principal: Extract<Principal, { kind: "task" }>): ContractPeer {
  return {
    async exchange(packet) {
      const op = opName(packet.method);
      if (op === undefined) return wireAnswer(packet.id, { ok: false, error: "method_not_found" });
      const { outcome, effects } = await app.gateway.calls.call(principal, op, packet.params);
      await app.gateway.applyEffects(effects);
      return wireAnswer(packet.id, outcome);
    },
    drain: () => [],
    close: async () => undefined,
  };
}

/** A fake node on `/node`: what the hub sends it is kept in a trace; it never answers on its own. */
export class FakeNode implements ContractNodeControl {
  readonly #app: () => HubApp;
  readonly device: string;
  readonly #host: string;
  readonly #protocol: { min: number; max: number };
  readonly #trace: HubToNode[] = [];
  readonly #waiters: { type: HubToNode["type"]; after: number; resolve(frame: HubToNode): void }[] = [];
  readonly #taken = new Map<string, number>();
  #control: ReturnType<HubApp["nodeControl"]> | undefined;
  #nextCall = 1;
  readonly #cliWaiting = new Map<string, (frame: HubToNode) => void>();
  readonly #listeners: ((frame: HubToNode) => void)[] = [];

  constructor(app: () => HubApp, device: string, host: string, protocol = { min: NODE_PROTOCOL_MIN, max: NODE_PROTOCOL_MAX }) {
    this.#app = app;
    this.device = device;
    this.#host = host;
    this.#protocol = protocol;
  }

  get connected(): boolean {
    return this.#control !== undefined;
  }

  async setConnected(connected: boolean): Promise<void> {
    if (!connected) {
      const control = this.#control;
      this.#control = undefined;
      await control?.closed();
      return;
    }
    if (this.#control !== undefined) return;
    this.#control = this.#app().nodeControl({ device: this.device, host: this.#host }, { send: (text) => this.#received(text), close: () => undefined });
    await this.send({
      type: "hello",
      protocol: this.#protocol,
      node_version: "9.0.0",
      hostname: "fixture",
      platform: "macos",
      arch: "arm64",
      os_version: "15.0",
      install: "direct",
    });
  }

  /** Hands a message to the hub's control entry; resolves once the hub has handled it. */
  async send(message: NodeToHub): Promise<void> {
    if (this.#control === undefined) await this.setConnected(true);
    await this.#control?.receive(JSON.stringify(message));
  }

  /** A `cove` command forwarded with `cli_call`: resolves with the hub's `cli_call_result`. */
  async cli(identity: Extract<NodeToHub, { type: "cli_call" }>["identity"], op: string, params: JsonValue): Promise<HubToNode> {
    const id = `cli-${this.#nextCall++}`;
    const answered = new Promise<HubToNode>((resolve) => this.#cliWaiting.set(id, resolve));
    await this.send({ type: "cli_call", id, identity, op, params });
    return answered;
  }

  waitFor(type: HubToNode["type"]): Promise<unknown> {
    const after = this.#taken.get(type) ?? 0;
    const index = this.#trace.findIndex((frame, i) => i >= after && frame.type === type);
    if (index >= 0) {
      this.#taken.set(type, index + 1);
      return Promise.resolve(this.#trace[index]);
    }
    return new Promise((resolve) => this.#waiters.push({ type, after, resolve }));
  }

  trace(): readonly unknown[] {
    return [...this.#trace];
  }

  /** Hears every message the hub sends this node, as it arrives (a test node that serves links). */
  onFrame(listener: (frame: HubToNode) => void): void {
    this.#listeners.push(listener);
  }

  #received(text: string): void {
    const parsed = parseJson(text);
    if (!parsed.ok || !isJsonObject(parsed.value)) throw new Error("the hub sent a node a non-object message");
    const frame = HubToNodeSchema.parse(parsed.value);
    if (frame.type === "cli_call_result") {
      this.#cliWaiting.get(frame.id)?.(frame);
      this.#cliWaiting.delete(frame.id);
      return;
    }
    for (const listener of this.#listeners) listener(frame);
    this.#trace.push(frame);
    const index = this.#trace.length - 1;
    for (const waiter of [...this.#waiters]) {
      if (waiter.type !== frame.type || index < waiter.after) continue;
      this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
      this.#taken.set(frame.type, index + 1);
      waiter.resolve(frame);
    }
  }
}

/** A `cli_call_result` as a JSON-RPC answer, with the error's class code the wire would give it. */
export function cliAnswer(id: number, frame: HubToNode): unknown {
  if (frame.type !== "cli_call_result") throw new Error(`expected cli_call_result, got ${frame.type}`);
  if (frame.ok) return wireAnswer(id, { ok: true, value: frame.result });
  const { name, retryable: _retryable, ...data } = frame.error;
  return wireAnswer(id, { ok: false, error: isErrorName(name) ? name : "internal", data: jsonObject(data) });
}
