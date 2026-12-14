import { expect } from "bun:test";
import { type JsonObject, type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { CoveErrorDataSchema, ERRORS, type ErrorName, GENERAL_ERRORS, OPS, type OpName, opMethod } from "../../src/ops/index.js";
import type { HubToNode, NodeToHub } from "../../src/ops/node-control.js";
import type { Actor, Block, Seed } from "./fixtures.js";

export type RpcParams = JsonObject | JsonValue[];
export interface RpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly method: string;
  readonly params: RpcParams;
}

/** Passes raw RPC through a real in-process dispatcher; it must not filter fields or translate errors. */
export interface ContractPeer {
  exchange(request: RpcRequest): Promise<unknown>;
  /** Returns notifications delivered through the current completed action, without dropping any. */
  drain(): readonly unknown[];
  /** Waits for a matching wire notification without taking it out of the inbox. */
  waitForNotice?(matches: (message: unknown) => boolean): Promise<void>;
  terminalInput?(channel: number, bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface ContractNodeControl {
  /** Resolves after the hub has observed the real test link closing or reconnecting. Does not wait for RPC replies the test supplies. */
  setConnected(connected: boolean): Promise<void>;
  /** Resolves from an actual outgoing frame. Reading it does not remove it from the trace. */
  waitFor(type: HubToNode["type"]): Promise<unknown>;
  trace(): readonly unknown[];
}

export interface ContractTarget {
  /** Starts initialized unless explicitly opening a raw client for the handshake tests. */
  open(actor: Actor, mode?: "raw"): Promise<ContractPeer>;
  /** Delivers a real node control message to the in-process boundary. */
  sendNode?(device: string, message: NodeToHub): Promise<unknown>;
  nodeControl?(device: string): ContractNodeControl;
  /** Invokes the HTTP/SSE handler directly, not a socket or the global fetch. */
  http?(request: Request): Promise<Response>;
  credential?(actor: Actor): Promise<string>;
  /** Advances the fixture's injected clock and finishes work already due at that instant. */
  advance?(nowMs: number): Promise<void>;
  /** Introduces a fake upstream ABP interaction without manufacturing any notification. */
  emitPending?(session: string, interaction: string): Promise<string>;
  /** Captured gateway-to-aggregator calls, without synthesizing any from the test's input. */
  takeForwarded?(): readonly { readonly method: string; readonly params: RpcParams }[];
  /** Restarts the in-process hub over the same fixture data. */
  restartHub?(): Promise<void>;
  close(): Promise<void>;
}

export interface ContractCase {
  readonly title: string;
  readonly op: OpName;
  readonly block: Block;
  readonly actor: Actor;
  readonly seed: Seed;
  readonly params: RpcParams;
  readonly expect: { readonly result: JsonObject } | { readonly error: ErrorName; readonly data?: JsonObject };
}

const response = z.union([
  z.object({ jsonrpc: z.literal("2.0"), id: z.int(), result: JsonValueSchema, error: z.never().optional() }),
  z.object({ jsonrpc: z.literal("2.0"), id: z.int(), result: z.never().optional(), error: z.object({ code: z.int(), message: z.string(), data: CoveErrorDataSchema }) }),
]);

export type Reply = z.output<typeof response>;

export function rpc(peer: ContractPeer) {
  let id = 0;
  return async (method: string, params: RpcParams): Promise<Reply> => {
    const request = { jsonrpc: "2.0", id: ++id, method, params } as const;
    const reply = response.parse(await peer.exchange(request));
    expect(reply.id).toBe(request.id);
    return reply;
  };
}

export function readResult<T>(reply: Reply, schema: z.ZodType<T>): T {
  if (reply.error) throw new Error(`expected a result, got ${reply.error.data.name}`);
  return schema.parse(reply.result);
}

export function expectError(reply: Reply, name: ErrorName, data?: JsonObject): void {
  if (!reply.error) throw new Error(`expected ${name}, got a result`);
  expect(reply.error.code).toBe(ERRORS[name].code);
  expect(reply.error.data.name).toBe(name);
  expect(reply.error.data.retryable).toBe(ERRORS[name].retryable);
  if (data !== undefined) expect(reply.error.data).toMatchObject(data);
}

export function caseProblem(c: ContractCase): string | undefined {
  const { params, errors } = OPS[c.op];
  const parsed = params.safeParse(c.params);
  if (!("error" in c.expect)) return parsed.success ? undefined : parsed.error.message;
  if (![...errors, ...GENERAL_ERRORS].includes(c.expect.error)) return `unknown error ${c.expect.error} for ${c.op}`;
  if (c.expect.error === "invalid_params") return parsed.success ? "the invalid input unexpectedly parses" : undefined;
  return parsed.success ? undefined : parsed.error.message;
}

export async function runCase(target: ContractTarget, c: ContractCase): Promise<void> {
  const peer = await target.open(c.actor);
  try {
    const reply = await rpc(peer)(opMethod(c.op), c.params);
    if ("error" in c.expect) expectError(reply, c.expect.error, c.expect.data);
    else {
      readResult<unknown>(reply, OPS[c.op].result);
      expect(reply.result).toMatchObject(c.expect.result);
    }
  } finally {
    await peer.close();
  }
}
