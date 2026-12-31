// `_cove/*` notifications besides `_cove/changed` (docs/architecture/api.md §4.3, §4.4), and the events of the
// desktop's `GET /notify` stream. Events inside a session all go through ABP.
import { openEnum } from "@agent-bridge/protocol";
import * as z from "zod";

import { NOTIFY_PREVIEW_MAX_CHARS } from "../shared/constants.js";
import { PushBodySchema } from "../shared/schemas/push.js";
import type { Milestone } from "./define.js";
import type { OpName } from "./index.js";
import { Id, RequestId } from "./types/index.js";
import { ChangedParamsSchema } from "./watch.js";

export const ClosingReasonSchema = openEnum(["credential_revoked", "hub_restarting"], "Why the hub closes the connection.");

export const SessionLaunchProgressSchema = z.discriminatedUnion("stage", [
  z.object({ request_id: RequestId, stage: z.literal("creating_session"), copy: z.object({ bytes: z.int().nonnegative(), total_bytes: z.int().nonnegative().optional() }).optional() }),
  z.object({ request_id: RequestId, stage: z.literal("creating_worktree"), worktree_name: z.string().min(1) }),
  z.object({ request_id: RequestId, stage: z.literal("starting_agent"), agent: Id }),
  z.object({ request_id: RequestId, stage: z.literal("resuming_session") }),
]);
export type SessionLaunchProgress = z.infer<typeof SessionLaunchProgressSchema>;

export const CODE_USED_OPS = {
  "client/create_pairing": "client",
  "node/create_join": "node",
} as const satisfies Partial<Record<OpName, string>>;
export const CodeUsedSchema = z.object({ kind: z.enum(Object.values(CODE_USED_OPS)), request_id: RequestId });
export type CodeUsed = z.infer<typeof CodeUsedSchema>;

export interface NotificationSpec {
  readonly description: string;
  readonly params: z.ZodType;
  readonly milestone: Milestone;
}

/** Notifications the hub sends on `/abp`, by name without the `_cove/` prefix. */
export const NOTIFICATIONS = {
  changed: {
    description: "A change on a subscribed topic (`_cove/watch`).",
    params: ChangedParamsSchema,
    milestone: "M1",
  },
  "code/used": {
    description: "A successful pairing or node join. Sent only to the issuing client, with its original request ID. After reconnect, check request/get.",
    params: CodeUsedSchema,
    milestone: "M7",
  },
  "session/launch_progress": {
    description: "Live steps of a create or resume request, only on the requesting connection and only before its response. Agent receipt comes from the session itself.",
    params: SessionLaunchProgressSchema,
    milestone: "M1",
  },
  "fs/changed": {
    description: "A watched directory or file changed (the node merges changes within 500 ms); also once at the end of each agent turn, to refresh git marks. Paths only.",
    params: z.object({ watch: Id, paths: z.array(z.string()) }),
    milestone: "M6",
  },
  "agent/login_hinted": {
    description: "A login link or device code seen in a setup terminal's output. Sent to the connection that started the login.",
    params: z.object({ session: Id, kind: openEnum(["url", "device_code"], "What was seen."), url: z.string().optional(), code: z.string().optional() }),
    milestone: "M6",
  },
  "connection/closing": {
    description: "The hub closes this connection next. `credential_revoked`: delete this domain's cache and credential and go back to pairing. `hub_restarting`: reconnect with backoff.",
    params: z.object({ reason: ClosingReasonSchema }),
    milestone: "M1",
  },
} as const satisfies Record<string, NotificationSpec>;

/** A notification not yet withdrawn, as the desktop shows it. */
export const PostedSchema = z
  .object({
    id: Id,
    kind: openEnum(["pending", "done", "error"], "What happened; the text is localized by kind."),
    session: Id,
    agent: PushBodySchema.shape.agent,
    interaction_kind: PushBodySchema.shape.interaction_kind,
    background: PushBodySchema.shape.background,
    task: PushBodySchema.shape.task,
    event: PushBodySchema.shape.event,
    title: z.string().describe("The session's title, or the scheduled task's name."),
    device: z.string().describe("The device's name."),
    preview: z.string().max(NOTIFY_PREVIEW_MAX_CHARS).optional().describe("Short preview of the request, reply or error. For a dialog, only the screen title is shown."),
    previous_id: Id.optional().describe("Silently replace this local notification."),
    request: Id.optional().describe("The request identifier used to compute id. A delivery failure uses a digest of the input ID."),
    interaction: Id.optional().describe("With `occurrence`, the card to open in the session."),
    occurrence: z.string().optional().describe("The showing of the interaction to locate, even after it was resolved."),
    sound: z.boolean(),
  })
  .describe("A notification the desktop shows; the domain is the stream's own.");
export type Posted = z.infer<typeof PostedSchema>;

/**
 * Events of `GET /notify`. On every connect the stream starts with `sync`: every notification not withdrawn. The
 * desktop closes what is not in it and shows only what it has not shown, so `Last-Event-ID` is not used.
 */
export const NOTIFY_EVENTS = {
  sync: z.object({ items: z.array(PostedSchema) }),
  posted: PostedSchema,
  withdrawn: z.object({ ids: z.array(Id) }),
} as const;
