import { type ClientConfig, ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { CommandSchema, type JsonObject, UInt16Schema, utf8Decode, utf8DecodeStrict, utf8Encode } from "@agent-bridge/protocol";
import { encodeFrame, FrameDecoder } from "@agent-bridge/wire";
import * as z from "zod";

import { canonical, compareLists, type Mismatch } from "./compare.js";

const FrameJsonSchema = z
  .object({
    kind: z.int().min(0).max(255),
    channel: z.int().min(0).max(0xffff).default(0),
    json: z.unknown().optional().describe("Payload as JSON (JSON-RPC frames)."),
    text: z.string().optional().describe("Payload as UTF-8 text (terminal frames)."),
    hex: z.string().optional().describe("Payload as hex, for bytes that are neither."),
  })
  .describe("A frame, spelled out: the runner encodes it with the 8-byte header.");
export type FrameJson = z.infer<typeof FrameJsonSchema>;

const expect = z.array(z.unknown()).describe("Outputs the step must produce, in order, in their JSON form.");

const StepSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("command"), command: z.unknown().describe("A client request `{ method, params }`."), expect }),
  z.object({ do: z.literal("request"), method: z.string(), params: z.record(z.string(), z.unknown()).optional(), expect }),
  z.object({
    do: z.literal("receive"),
    frames: z.array(FrameJsonSchema),
    chunk: z.int().positive().optional().describe("Feed the bytes this many at a time."),
    expect,
  }),
  z.object({ do: z.literal("receive_hex"), hex: z.string(), expect }),
  z.object({ do: z.literal("tick"), now_ms: z.number().nonnegative(), expect }),
  z.object({ do: z.literal("terminal_input"), channel: z.int(), text: z.string(), expect }),
]);

export const ClientCaseSchema = z
  .object({
    description: z.string(),
    config: z
      .object({
        request_timeout_ms: z.int().positive().optional(),
        max_frame_payload: z.int().positive().optional(),
        capabilities: z.record(z.string(), z.record(z.string(), z.unknown())).optional().describe("Client capabilities."),
      })
      .optional(),
    steps: z.array(StepSchema),
    sessions: z.record(z.string(), z.unknown()).optional().describe("Final snapshot per session id (`null`: no snapshot), as JSON."),
    terminals: z.record(z.string(), UInt16Schema.nullable()).optional().describe("Final terminal channel per session id (`null`: not attached)."),
  })
  .describe("A language-neutral test case for client engines: bytes in, outputs and state out. Every client implementation runs the same cases.");
export type ClientCase = z.infer<typeof ClientCaseSchema>;

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, "");
  return Uint8Array.from(clean.match(/../g) ?? [], (b) => parseInt(b, 16));
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Encodes a spelled-out frame. */
export function encodeFrameJson(frame: FrameJson): Uint8Array {
  const payload = frame.json !== undefined ? utf8Encode(JSON.stringify(frame.json)) : frame.text !== undefined ? utf8Encode(frame.text) : hexToBytes(frame.hex ?? "");
  return encodeFrame(frame.kind, frame.channel, payload);
}

/** Spells out the frames in a byte string. */
export function decodeFramesJson(bytes: Uint8Array): object[] {
  return new FrameDecoder().push(bytes).frames.map((f) => {
    const text = utf8DecodeStrict(f.payload);
    if (f.kind === 1 && text !== undefined) return { kind: f.kind, channel: f.channel, json: JSON.parse(text) as unknown };
    return text !== undefined ? { kind: f.kind, channel: f.channel, text } : { kind: f.kind, channel: f.channel, hex: bytesToHex(f.payload) };
  });
}

/**
 * The JSON form of a client output, as used in client cases. Free-text
 * diagnostics (`protocol_error` messages) are left out because they differ
 * between implementations.
 */
export function clientOutputJson(output: ClientOutput): object {
  switch (output.type) {
    case "send":
      return output.request === undefined ? { type: "send", frames: decodeFramesJson(output.bytes) } : { type: "send", request: output.request, frames: decodeFramesJson(output.bytes) };
    case "response":
      return output.outcome.ok ? { type: "response", request: output.request, result: output.outcome.value } : { type: "response", request: output.request, error: output.outcome.error };
    case "terminal":
      return { type: "terminal", channel: output.channel, text: utf8Decode(output.bytes) };
    case "protocol_error":
      return { type: "protocol_error" };
    default:
      return output;
  }
}

/** The engine settings a case's `config` asks for. */
export function clientConfigOf(config: ClientCase["config"]): ClientConfig {
  return {
    ...(config?.request_timeout_ms === undefined ? {} : { requestTimeoutMs: config.request_timeout_ms }),
    ...(config?.max_frame_payload === undefined ? {} : { maxFramePayload: config.max_frame_payload }),
    ...(config?.capabilities === undefined ? {} : { capabilities: config.capabilities as never }),
  };
}

/** Runs a client case against {@link ClientEngine}; an empty list means it passed. */
export function runClientCase(value: unknown): Mismatch[] {
  const parsed = ClientCaseSchema.safeParse(value);
  if (!parsed.success) return [{ what: "case", actual: parsed.error.message }];
  const c = parsed.data;
  const engine = new ClientEngine(clientConfigOf(c.config));
  const mismatches: Mismatch[] = [];
  // Interactions seen over so far, for invariant 2.
  const over = new Set<string>();
  c.steps.forEach((step, index) => {
    let outputs: ClientOutput[] = [];
    switch (step.do) {
      case "command": {
        const command = CommandSchema.safeParse(step.command);
        if (!command.success) {
          mismatches.push({ what: `step ${index}: command`, actual: command.error.message });
          return;
        }
        outputs = engine.command(command.data);
        break;
      }
      case "request":
        outputs = engine.request(step.method, (step.params ?? {}) as JsonObject);
        break;
      case "receive": {
        const bytes = step.frames.map(encodeFrameJson).flatMap((b) => [...b]);
        const size = step.chunk ?? bytes.length;
        for (let at = 0; at < bytes.length; at += size) outputs.push(...engine.onBytes(Uint8Array.from(bytes.slice(at, at + size))));
        break;
      }
      case "receive_hex":
        outputs = engine.onBytes(hexToBytes(step.hex));
        break;
      case "tick":
        outputs = engine.tick(step.now_ms);
        break;
      case "terminal_input":
        outputs = engine.terminalInput(step.channel, utf8Encode(step.text));
        break;
    }
    mismatches.push(...compareLists(`step ${index} (${step.do})`, outputs.map(clientOutputJson), step.expect));
    mismatches.push(...invariants(engine, index, over));
  });
  for (const [id, expected] of Object.entries(c.sessions ?? {})) {
    const actual = engine.session(id) ?? null;
    if (canonical(actual) !== canonical(expected)) mismatches.push({ what: `session ${id}`, expected, actual });
  }
  for (const [id, expected] of Object.entries(c.terminals ?? {})) {
    const actual = engine.terminalChannel(id) ?? null;
    if (actual !== expected) mismatches.push({ what: `terminal ${id}`, expected, actual });
  }
  return mismatches;
}

/**
 * The invariants that hold after every step (0.7): an input is never shown
 * twice (by id, among pending inputs and delivered user messages); an
 * interaction that is over is never pending again (`over` holds the ones
 * seen over in earlier steps of the case, and gains this step's); the same
 * snapshot and events give the same state (checked by comparing with the
 * expected snapshots at the end).
 */
function invariants(engine: ClientEngine, index: number, over: Set<string>): Mismatch[] {
  const out: Mismatch[] = [];
  for (const snapshot of engine.sessions()) {
    const pending = snapshot.inputs.map((i) => i.id);
    const delivered = snapshot.items.flatMap((i) => {
      const body = i.body as { type: string; input_id?: unknown };
      return body.type === "user_message" && typeof body.input_id === "string" ? [body.input_id] : [];
    });
    const all = [...pending, ...delivered];
    if (new Set(all).size !== all.length) out.push({ what: `step ${index}: invariant 1`, actual: `an input shows up twice in ${snapshot.session.id}` });
    for (const interaction of snapshot.interactions) {
      const key = `${snapshot.session.id}\0${interaction.id}`;
      const open = interaction.state === "pending" || interaction.state === "resolving";
      if (!open) over.add(key);
      else if (over.has(key)) out.push({ what: `step ${index}: invariant 2`, actual: `interaction ${interaction.id} is pending again` });
    }
  }
  return out;
}
