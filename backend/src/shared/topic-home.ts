// Control messages for one node-to-node copy, relayed by the hub with back pressure.
import * as z from "zod";
import { FS_CHUNK_BYTES } from "./constants.js";

export const HomeId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export function fileTarget(session: string) {
  const match = /^topic-home:([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)$/.exec(session);
  return match?.[1] && match[2] ? { topic: match[1], device: match[2] } : undefined;
}

const entry = { path: z.string().min(1), mode: z.int().min(0).max(511) };
export const HomePart = z.discriminatedUnion("kind", [
  z.object({ ...entry, kind: z.literal("dir") }),
  z.object({ ...entry, kind: z.literal("link"), target: z.string(), directory: z.boolean() }),
  z.object({ ...entry, kind: z.literal("file"), offset: z.int().nonnegative(), bytes: z.base64().max(2 * FS_CHUNK_BYTES), last: z.boolean() }),
]);
export type HomePart = z.infer<typeof HomePart>;
export const HomeStep = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ensure"), name: z.string(), existing: z.boolean(), required: z.boolean().optional() }),
  z.object({ action: z.literal("discard"), fingerprint: z.string(), workspace: z.string() }),
  z.object({ action: z.literal("send") }),
  z.object({ action: z.literal("receive"), part: HomePart }),
  z.object({ action: z.literal("install"), digest: z.string() }),
  z.object({ action: z.literal("verify"), digest: z.string() }),
  z.object({ action: z.literal("abort") }),
]);
export const HomeRequest = z.object({ topic: HomeId, transfer: HomeId, step: HomeStep });
export type HomeRequest = z.infer<typeof HomeRequest>;
export const HomeReply = z.object({ path: z.string(), workspace: z.string(), fingerprint: z.string().optional() });
const size = { total_bytes: z.int().nonnegative().optional() };
export const HomeChunk = z.union([z.object({ ...size, part: HomePart }), z.object({ ...size, digest: z.string() })]);
