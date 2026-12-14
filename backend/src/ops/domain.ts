// The domain: name, settings, backups, updates, and the CLI-only audit and doctor (docs/architecture/api.md §3.5).
// Exporting the recovery key and restoring have no operation: only `cove hub …` on the hub's device.
import { CursorSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { defineOp } from "./define.js";
import {
  AuditEntrySchema,
  AvatarRef,
  BackupSettingsSchema,
  ConnectionSettingsSchema,
  CoveProfileSchema,
  DomainSchema,
  Empty,
  Id,
  page,
  pageParams,
  RequestId,
  UpdateRoundSchema,
  Version,
} from "./types/index.js";

const all = { callers: ["client", "cli"], human_only: true } as const;

export const DOMAIN_OPS = {
  "profile/get": defineOp({
    description: "Reads the domain owner's display name and optional avatar content reference.",
    params: Empty,
    result: z.object({ profile: CoveProfileSchema, avatar_max_bytes: z.int().positive() }),
    ...all,
    milestone: "M7",
    audit: false,
  }),
  "profile/update": defineOp({
    description: "Changes one profile field. Omit the avatar ref to restore the initials.",
    params: z.discriminatedUnion("field", [z.object({ field: z.literal("name"), name: z.string().trim().min(1) }), z.object({ field: z.literal("avatar"), avatar: AvatarRef.optional() })]),
    result: z.object({ profile: CoveProfileSchema }),
    errors: ["attachment_too_large"],
    ...all,
    milestone: "M7",
    audit: true,
  }),
  "domain/get": defineOp({
    description: "The domain, and where to subscribe to its changes.",
    params: Empty,
    result: z.object({ domain: DomainSchema, cursor: CursorSchema }),
    callers: ["client", "cli"],
    topic: "domain",
    milestone: "M1",
    audit: false,
  }),
  "domain/rename": defineOp({
    description: "Renames the domain; the last write wins.",
    params: z.object({ name: z.string().min(1) }),
    result: z.object({ domain: DomainSchema }),
    ...all,
    milestone: "M1",
    audit: true,
  }),
  "domain/update_settings": defineOp({
    description: "Replaces one class of settings as a whole; the drawer sends one call per control.",
    params: z.discriminatedUnion("key", [
      z.object({ key: z.literal("backup"), value: BackupSettingsSchema, version: Version }),
      z.object({ key: z.literal("connection"), value: ConnectionSettingsSchema, version: Version }),
    ]),
    result: z.object({ domain: DomainSchema }),
    errors: ["invalid_settings", "dir_unwritable"],
    ...all,
    milestone: "M1",
    audit: true,
  }),
  "backup/run": defineOp({
    module: "backup",
    description: "Starts a backup now; the result comes on the `domain` topic.",
    params: z.object({ request_id: RequestId }),
    result: z.object({ domain: DomainSchema }),
    errors: ["backup_in_progress"],
    ...all,
    milestone: "M1",
    audit: true,
  }),
  "update/start": defineOp({
    description: "Updates everything to `version`: the hub first, then every online node. `cove hub upgrade` calls it too.",
    params: z.object({ request_id: RequestId, version: z.string().min(1) }),
    result: z.object({ round: UpdateRoundSchema }),
    errors: ["update_in_progress", "no_update_available", "version_changed"],
    ...all,
    milestone: "M7",
    audit: true,
  }),
  "update/retry": defineOp({
    description: "Starts the whole round again: every online device not on the target version; the hub is skipped when already updated.",
    params: z.object({ request_id: RequestId }),
    result: z.object({ round: UpdateRoundSchema }),
    errors: ["update_in_progress", "no_update_available"],
    ...all,
    milestone: "M7",
    audit: true,
  }),
  "audit/list": defineOp({
    description: "The audit log (`cove audit`).",
    params: z.object({ session: Id.optional(), target: Id.optional(), ...pageParams }),
    result: page(AuditEntrySchema),
    callers: ["cli"],
    human_only: true,
    paged: true,
    milestone: "M7",
    audit: false,
  }),
  "doctor/run": defineOp({
    description: "Check hub health, agent files, macOS hc registration and the login session on the selected device. Set fix to repair files and restart misplaced hc only when idle.",
    params: z.object({ device: Id.optional(), fix: z.boolean().optional() }),
    result: z.object({ checks: z.array(z.object({ scope: z.string(), name: z.string(), ok: z.boolean(), reason: z.string().optional() })) }),
    callers: ["cli"],
    human_only: true,
    milestone: "M7",
    audit: false,
  }),
} as const;
