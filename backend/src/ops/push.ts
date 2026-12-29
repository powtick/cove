// Per-client notification registration, preferences and presence (api.md §3.8).
import * as z from "zod";

import { PRESENCE_SESSIONS_MAX } from "../shared/constants.js";
import { defineOp } from "./define.js";
import { Empty, Id } from "./types/index.js";

export const NotifyPrefsSchema = z.object({ pending: z.boolean(), done: z.boolean(), error: z.boolean(), sound: z.boolean() }).describe("Which notifications the caller wants; all on by default.");
export type NotifyPrefs = z.infer<typeof NotifyPrefsSchema>;

export const DesktopPresenceSchema = z.strictObject({ active: z.boolean() });

const self = { module: "push", scope: ["self"], callers: ["client"] } as const;

export const PUSH_OPS = {
  "push/register": defineOp({
    description:
      "Registers this iOS client for push. Payloads are encrypted with X25519 + HKDF-SHA256 + AES-256-GCM; `key_id` goes into the payload so the notification extension finds the private key, and shows a notification without text when it cannot.",
    params: z.object({
      token: z
        .string()
        .max(512)
        .regex(/^(?:[a-fA-F0-9]{2})+$/),
      environment: z.enum(["production", "sandbox"]),
      public_key: z
        .string()
        .regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/)
        .describe("X25519 public key, base64."),
      key_id: z.string().min(1).max(64),
    }),
    result: Empty,
    ...self,
    milestone: "M2",
    audit: true,
  }),
  "push/unregister": defineOp({
    description: "Drops this client's push registration.",
    params: Empty,
    result: Empty,
    ...self,
    milestone: "M2",
    audit: true,
  }),
  "client/notify_prefs": defineOp({
    description: "The caller's notification switches.",
    params: Empty,
    result: z.object({ prefs: NotifyPrefsSchema }),
    ...self,
    milestone: "M1",
    audit: false,
  }),
  "client/set_notify_prefs": defineOp({
    description: "Sets the caller's notification switches.",
    params: z.object({ prefs: NotifyPrefsSchema }),
    result: z.object({ prefs: NotifyPrefsSchema }),
    ...self,
    milestone: "M1",
    audit: true,
  }),
  "presence/report": defineOp({
    description: "Where the person is: app foreground or background, which sessions are open, the desktop idle across the threshold. Going to the background reports `active: false` at once.",
    params: z.object({
      ...DesktopPresenceSchema.shape,
      foreground_session: Id.nullable().optional(),
      foreground_sessions: z.array(Id).max(PRESENCE_SESSIONS_MAX).optional().describe("Every session on screen, when there are several. Taken together with `foreground_session`."),
    }),
    result: Empty,
    scope: ["self"],
    callers: ["client"],
    milestone: "M2",
    audit: false,
  }),
} as const;
