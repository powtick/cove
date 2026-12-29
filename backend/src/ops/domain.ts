// The domain: name, settings, backups, updates, and the CLI-only audit and doctor (docs/architecture/api.md §3.5).
// Exporting the recovery key and restoring have no operation: only `cove hub …` on the hub's device.
import { CursorSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { defineOp } from "./define.js";
import {
  AuditEntrySchema,
  AutomationsSettingsSchema,
  BackupSettingsSchema,
  ConnectionSettingsSchema,
  DomainLogo,
  DomainSchema,
  Empty,
  Id,
  page,
  pageParams,
  RequestId,
  UpdateRoundSchema,
  Version,
} from "./types/index.js";

const all = { callers: ["client", "cli"] } as const;

export const DOMAIN_OPS = {
  "domain/get": defineOp({
    description: "The domain, and where to subscribe to its changes.",
    params: Empty,
    result: z.object({ domain: DomainSchema, cursor: CursorSchema }),
    ...all,
    topic: "domain",
    milestone: "M1",
    audit: false,
  }),
  "domain/rename": defineOp({
    description: "Renames the domain; the last write wins.",
    params: z.object({ name: z.string().min(1) }),
    result: z.object({ domain: DomainSchema }),
    errors: ["name_too_long"],
    ...all,
    milestone: "M1",
    audit: true,
  }),
  "domain/set_logo": defineOp({
    description: "Gives the domain an uploaded picture as its logo; without `logo` it has none. The last write wins.",
    params: z.object({ logo: DomainLogo.optional() }),
    result: z.object({ domain: DomainSchema }),
    errors: ["attachment_too_large"],
    callers: ["client"],
    milestone: "M7",
    audit: true,
  }),
  "domain/update_settings": defineOp({
    description: "Replaces one class of settings as a whole; the drawer sends one call per control.",
    params: z.discriminatedUnion("key", [
      z.object({ key: z.literal("backup"), value: BackupSettingsSchema, version: Version }),
      z.object({ key: z.literal("connection"), value: ConnectionSettingsSchema, version: Version }),
      z.object({ key: z.literal("automations"), value: AutomationsSettingsSchema, version: Version }),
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
  "update/check": defineOp({
    description: "Checks the release source now; progress and the result come on the `domain` topic.",
    params: Empty,
    result: z.object({ domain: DomainSchema }),
    ...all,
    milestone: "M7",
    audit: false,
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
    paged: true,
    milestone: "M7",
    audit: false,
  }),
  "doctor/run": defineOp({
    description: "Check hub health, agent files, macOS hc registration and the login session on the selected device. Set fix to repair files and restart misplaced hc only when idle.",
    params: z.object({ device: Id.optional(), fix: z.boolean().optional() }),
    result: z.object({ checks: z.array(z.object({ scope: z.string(), name: z.string(), ok: z.boolean(), reason: z.string().optional() })) }),
    callers: ["cli"],
    milestone: "M7",
    audit: false,
  }),
} as const;
