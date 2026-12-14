// The local administration protocol. It is never mounted on the HTTP/TLS listener.
import { JsonObjectSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { ConnectTargetSchema, type ErrorName, Id, isErrorName, ReleaseErrorSchema, UpdateRoundSchema } from "../../ops/index.js";
import { RELEASE_TOKEN_MAX_BYTES } from "../../shared/constants.js";
import { isLoopbackEndpoint } from "../../shared/schemas/network.js";

/** Docker's initial loopback route is for the host installer. Another device cannot use it. */
export function waitingForHostAddresses(install: "direct" | "docker", addrs: readonly string[]): boolean {
  return install === "docker" && addrs.every(isLoopbackEndpoint);
}

const Text = z.string().min(1);

export const InitialSetupSchema = z.strictObject({
  domain_name: Text,
  system_user: z.string().trim().min(1),
  recovery: z.discriminatedUnion("method", [z.strictObject({ method: z.literal("random") }), z.strictObject({ method: z.literal("passphrase"), passphrase: z.string() })]),
  device: z.strictObject({
    name: Text,
    platform: Text,
    hardware_id: Text.optional(),
    arch: Text.optional(),
    os_version: Text.optional(),
    model: Text.optional(),
  }),
});
export type SetupRequest = z.infer<typeof InitialSetupSchema>;

export const ReleaseToken = z
  .string()
  .max(RELEASE_TOKEN_MAX_BYTES)
  .regex(/^[A-Za-z0-9._-]+$/);
export const ReleaseTokenSaved = z.object({ saved: z.literal(true) });

export const AdminRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("release_token"), params: z.strictObject({ token: ReleaseToken }) }),
  z.strictObject({ op: z.literal("upgrade"), params: z.strictObject({ bundle: Text.optional(), stage_only: z.boolean() }) }),
  z.strictObject({ op: z.literal("status"), params: z.strictObject({}) }),
  z.strictObject({ op: z.literal("setup"), params: z.strictObject({ initial: InitialSetupSchema.optional() }) }),
  z.strictObject({ op: z.literal("create_pairing"), params: z.strictObject({}) }),
]);
export type AdminRequest = z.infer<typeof AdminRequestSchema>;

export const UpgradeDoneSchema = z.object({ version: Text, round: UpdateRoundSchema.optional() });
const Link = Text;
export const StatusSchema = ConnectTargetSchema.extend({
  version: Text,
  local_addr: Text,
  install: z.enum(["direct", "docker"]),
  setup_done: z.boolean(),
  release: z.object({ checking: z.boolean(), check_error: ReleaseErrorSchema.optional() }).optional(),
  online_nodes: z.int().nonnegative(),
  /** Where the hub is, without a pairing code. */
  link: Link.optional(),
});
export const SetupDoneSchema = z.strictObject({
  already: z.boolean(),
  hub_id: Id,
  /** The first client's pairing link on the first run; the plain one when the domain already existed. */
  link: Link,
  recovery_key: Text.optional(),
  join_token: Text.optional(),
});
export type SetupDone = z.infer<typeof SetupDoneSchema>;
export const PairingDoneSchema = z.strictObject({ link: Link, expires_at: Text });
export type PairingDone = z.infer<typeof PairingDoneSchema>;

export function adminReplySchema<T>(value: z.ZodType<T>) {
  return z.discriminatedUnion("ok", [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({
      ok: z.literal(false),
      error: z.custom<ErrorName>((name) => typeof name === "string" && isErrorName(name)),
      data: JsonObjectSchema.optional(),
    }),
  ]);
}
