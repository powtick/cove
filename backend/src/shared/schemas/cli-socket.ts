// Local CLI ↔ node protocol over `~/.cove/node/cli.sock` (newline-delimited JSON, `snake_case`).
import { JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { NodeErrorSchema } from "./node.js";

const Id = z.string().min(1);

export const CliSocketRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ id: Id, kind: z.literal("call"), op: Id, params: JsonValueSchema, files: z.array(Id).min(1).optional(), session_id: Id.optional() }),
  z.strictObject({ id: Id, kind: z.literal("hook"), agent: Id, session_id: Id, hook_pid: z.int().positive().optional(), body: z.string() }),
  z.strictObject({ id: Id, kind: z.literal("terminal_hook"), agent: Id, terminal: Id, hook_pid: z.int().positive(), body: z.string() }),
]);
export const CliHookReplySchema = z.object({ status: z.int().min(100).max(599), body: z.string(), topic_hint: z.string().optional() });
export type CliHookReply = z.infer<typeof CliHookReplySchema>;
export type CliSocketRequest = z.infer<typeof CliSocketRequestSchema>;
export type CliHookRequest = Exclude<CliSocketRequest, { kind: "call" }>;

export const CliSocketResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    id: Id,
    ok: z.literal(true),
    result: JsonValueSchema,
  }),
  z.object({
    id: Id,
    ok: z.literal(false),
    error: NodeErrorSchema,
  }),
]);
export type CliSocketResponse = z.infer<typeof CliSocketResponseSchema>;
