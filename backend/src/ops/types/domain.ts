// The domain: name, addresses, settings, backups and update rounds (api.md §1.6).
import { openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import {
  DEFAULT_ATTACHMENT_MAX_BYTES,
  DEFAULT_BACKUP_DAILY,
  DEFAULT_BACKUP_KEEP_DAILY,
  DEFAULT_BACKUP_KEEP_WEEKLY,
  DOMAIN_LOGO_MAX_BYTES,
  FS_CHUNK_BYTES,
  FS_EDIT_MAX_BYTES,
  FS_SEARCH_DEFAULT_LIMIT,
  ITEM_CONTENT_MAX_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  NOTIFY_HEARTBEAT_MS,
  PAGE_DEFAULT_LIMIT,
  PAGE_MAX_LIMIT,
  PHOTO_MAX_LONG_EDGE_PX,
  PRESENCE_REPORT_INTERVAL_MS,
  PUSH_ESCALATE_MS,
  RESOURCE_CRITICAL_PERCENT,
  RESOURCE_WARN_PERCENT,
  TOPIC_REPO_NOTE_MAX_CHARS,
  TOPIC_REPOS_MAX,
} from "../../shared/constants.js";
import { InstallKindSchema, UpdateTargetStateSchema } from "../../shared/schemas/device.js";
import { CoveActorSchema } from "./actor.js";
import { Fingerprint, Id } from "./common.js";

export const BackupSettingsSchema = z
  .object({
    auto: z.boolean().describe("Back up every day."),
    path: z.string().describe("Where backups go, on the hub's device."),
    keep_daily: z.int().min(1),
    keep_weekly: z.int().min(0),
  })
  .describe("Domain setting `backup`.");

export const ConnectionSettingsSchema = z
  .object({
    attachment_max_bytes: z.int().min(1).describe("Largest plain-file attachment; images follow the agent's limit."),
  })
  .describe("Domain setting `connection`.");

export const AutomationsSettingsSchema = z
  .object({ paused: z.boolean().describe("No scheduled task runs by itself. Each task keeps its own paused state, and running one now still works.") })
  .describe("Domain setting `automations`.");

/** Defaults of the settings when the domain is made (the hub's config may give other first values). */
export const SETTING_DEFAULTS = {
  backup: { auto: DEFAULT_BACKUP_DAILY, keep_daily: DEFAULT_BACKUP_KEEP_DAILY, keep_weekly: DEFAULT_BACKUP_KEEP_WEEKLY },
  connection: { attachment_max_bytes: DEFAULT_ATTACHMENT_MAX_BYTES },
  automations: { paused: false },
} as const;

export const RoundStateSchema = openEnum(["running", "done", "failed"], "Where an update round is.");

export const UpdateRoundSchema = z
  .object({
    id: Id,
    version: z.string(),
    state: RoundStateSchema,
    hub: UpdateTargetStateSchema.optional().describe("Absent when this round does not update the hub (it already runs the version)."),
    total: z.int().nonnegative().describe("Nodes in the round (the hub is not counted)."),
    done: z.int().nonnegative(),
    failed: z.int().nonnegative(),
    started_at: TimestampSchema,
    finished_at: TimestampSchema.optional(),
  })
  .describe("One round of “update everything”: the hub first, then every node that was online.");
export type UpdateRound = z.infer<typeof UpdateRoundSchema>;

export const HUB_ADDRESSES_DESCRIPTION =
  "Hub addresses (`host:port`). Clients start with the last successful address and try the others in parallel. They keep the first connection that passes fingerprint and connection checks and cancel the rest.";

export const ReleaseErrorSchema = z.object({
  name: z.literal("release_check_failed"),
  reason: z.enum(["unauthorized", "not_found", "network"]),
});
export type ReleaseError = z.infer<typeof ReleaseErrorSchema>;

export const DomainLogo = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe("The logo's content (`GET /files/{ref}`): a square picture clients draw as a circle.");

export const DomainSchema = z
  .object({
    hub_id: Id,
    name: z.string(),
    logo: DomainLogo.optional(),
    hub_version: z.string(),
    install: InstallKindSchema,
    addrs: z.array(z.string()).describe(HUB_ADDRESSES_DESCRIPTION),
    fingerprint: Fingerprint,
    settings: z.object({
      backup: z.object({ value: BackupSettingsSchema, version: z.int().min(1) }),
      connection: z.object({ value: ConnectionSettingsSchema, version: z.int().min(1) }),
      automations: z
        .object({ value: AutomationsSettingsSchema, version: z.int().min(1) })
        .optional()
        .describe("Absent on a hub from before scheduled tasks."),
    }),
    update: z.object({
      available: z.object({ version: z.string(), notes_url: z.string().optional() }).optional(),
      round: UpdateRoundSchema.optional(),
      checking: z.boolean().optional().describe("True while a release check runs."),
      check_error: ReleaseErrorSchema.optional(),
    }),
    backup: z.object({
      running: z.boolean(),
      last: z.object({ at: TimestampSchema, ok: z.boolean(), size_bytes: z.int().nonnegative().optional(), error: z.string().optional() }).optional(),
    }),
    recovery_method: openEnum(["random", "passphrase"], "How the recovery key was made."),
  })
  .describe("The domain as the hub's drawer shows it.");
export type Domain = z.infer<typeof DomainSchema>;

/** Values clients use by default; `_cove/hello` sends the hub's (api.md §2). */
export const SharedConstantsSchema = z
  .object({
    resource_warn_percent: z.int(),
    resource_critical_percent: z.int(),
    attachment_max_bytes: z.int(),
    max_attachments_per_message: z.int(),
    photo_max_long_edge_px: z.int(),
    page_default_limit: z.int(),
    page_max_limit: z.int(),
    item_content_max_bytes: z.int().positive().optional(),
    fs_edit_max_bytes: z.int().positive(),
    fs_chunk_bytes: z.int().positive().optional(),
    fs_search_default_limit: z.int().positive().optional(),
    notify_heartbeat_ms: z.int().positive().optional(),
    presence_report_interval_ms: z.int().positive().optional(),
    push_escalate_ms: z.int().positive().optional(),
    topic_repos_max: z.int().positive().optional().describe("Maximum projects per topic. Presence indicates support for topic homes and project lists."),
    topic_repo_note_max_chars: z.int().positive().optional().describe("Maximum UTF-16 code units in a trimmed topic project note."),
    domain_logo_max_bytes: z.int().positive().optional().describe("The largest domain logo. A hub without `domain/set_logo` leaves it out."),
  })
  .describe("Thresholds and limits clients need.");
export type SharedConstants = z.infer<typeof SharedConstantsSchema>;

/** The defaults compiled into clients (generated code), until `_cove/hello` gives the hub's. */
export const SHARED_CONSTANTS = {
  resource_warn_percent: RESOURCE_WARN_PERCENT,
  resource_critical_percent: RESOURCE_CRITICAL_PERCENT,
  attachment_max_bytes: DEFAULT_ATTACHMENT_MAX_BYTES,
  max_attachments_per_message: MAX_ATTACHMENTS_PER_MESSAGE,
  photo_max_long_edge_px: PHOTO_MAX_LONG_EDGE_PX,
  page_default_limit: PAGE_DEFAULT_LIMIT,
  page_max_limit: PAGE_MAX_LIMIT,
  item_content_max_bytes: ITEM_CONTENT_MAX_BYTES,
  fs_edit_max_bytes: FS_EDIT_MAX_BYTES,
  fs_chunk_bytes: FS_CHUNK_BYTES,
  fs_search_default_limit: FS_SEARCH_DEFAULT_LIMIT,
  notify_heartbeat_ms: NOTIFY_HEARTBEAT_MS,
  presence_report_interval_ms: PRESENCE_REPORT_INTERVAL_MS,
  push_escalate_ms: PUSH_ESCALATE_MS,
  topic_repos_max: TOPIC_REPOS_MAX,
  topic_repo_note_max_chars: TOPIC_REPO_NOTE_MAX_CHARS,
  domain_logo_max_bytes: DOMAIN_LOGO_MAX_BYTES,
} satisfies SharedConstants;

export const AuditEntrySchema = z
  .object({
    id: Id,
    at: TimestampSchema,
    actor: CoveActorSchema,
    op: z.string().describe("`_cove/…` or an ABP method."),
    category: z.string().optional().describe("ABP method category."),
    session: Id.optional(),
    target: Id.optional().describe("The device, client, task, … it acted on."),
    outcome: openEnum(["ok", "error"], "How it ended."),
    error: z.string().optional().describe("Error name when it failed."),
    request_id: z.string().optional(),
  })
  .describe("One entry of the audit log (`cove audit`).");
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
