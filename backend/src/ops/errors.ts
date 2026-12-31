// Error names of `_cove/*`, HTTP and the CLI (docs/architecture/api.md §1.7, §7). Codes are only ABP's error
// classes; the stable detail is `data.name`. ABP names Cove returns as they are listed with `abp: true`.
import { AbpErrorCode, ERROR_NAMES, ErrorDataSchema, errorCodeOf, JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { WorktreeSchema } from "../shared/schemas/workspace.js";
import { HubModuleSchema } from "./modules.js";

/** Closed vocabulary for topic_home_failed.reason, including portable filesystem diagnostics. */
export const TopicHomeReasonSchema = z.enum([
  "already_exists",
  "git_init",
  "git_commit",
  "register_failed",
  "missing_home",
  "unsafe_directory",
  "unsupported_entry",
  "invalid_path",
  "invalid_offset",
  "short_read",
  "short_write",
  "source_changed",
  "verification_failed",
  "invalid_reply",
  "interrupt_failed",
  "missing_summary",
  "still_running",
  "io_error",
  "EACCES",
  "EPERM",
  "ENOSPC",
  "EDQUOT",
  "EROFS",
  "ENOENT",
  "EEXIST",
  "EBUSY",
  "ENAMETOOLONG",
  "EMFILE",
  "EIO",
  "ELOOP",
  "ENOTDIR",
  "ENOTEMPTY",
  "EXDEV",
]);
export function topicHomeReason(value: unknown) {
  return TopicHomeReasonSchema.safeParse(value).data ?? "io_error";
}

/** Every field a Cove error may carry in `data`, besides ABP's `name`, `retryable`, `message`, `category`, `current`. */
const FIELDS = {
  agent: z.string(),
  device: z.string(),
  module: HubModuleSchema,
  api: z.array(z.int()).describe("`unsupported_version`: the `_cove` API versions the hub speaks."),
  available: z.string().describe("The version now available."),
  branch: z.string(),
  current_version: z.string().describe("`file_changed`: the file's version now."),
  field: z.string().describe("The setting, secret or field that was refused."),
  files: z.int().nonnegative(),
  max_bytes: z.int().nonnegative(),
  min_length: z.int().nonnegative(),
  min_version: z.string(),
  offset: z.int().nonnegative(),
  reason: z.string(),
  reasons: z.array(z.string()).describe("Why the agent cannot start (`not_installed`, `auth_required`, …)."),
  request_id: z.string(),
  retry_after_s: z.int().nonnegative(),
  service: z.string(),
  session: z.string(),
  sessions: z.int().nonnegative(),
  worktree: WorktreeSchema,
} as const;
type Field = keyof typeof FIELDS;

/** `data` of every Cove error: ABP's error data plus the fields above, each optional. */
export const CoveErrorDataSchema = ErrorDataSchema.extend(z.object(FIELDS).partial().shape)
  .extend({ current: JsonValueSchema.optional().describe("`conflict`: the object as it is now.") })
  .describe("`data` of a Cove error. Unknown names are handled by their code's class.");
export type CoveErrorData = z.infer<typeof CoveErrorDataSchema>;

export interface ErrorSpec {
  readonly code: AbpErrorCode;
  readonly retryable: boolean;
  readonly fields: readonly Field[];
  /** The name is ABP's own. */
  readonly abp: boolean;
}

function cove(code: AbpErrorCode, retryable: boolean, ...fields: Field[]): ErrorSpec {
  return { code, retryable, fields, abp: false };
}

function abp(name: string, ...fields: Field[]): ErrorSpec {
  const code = errorCodeOf(name);
  return { code, retryable: code === AbpErrorCode.Unavailable, fields, abp: true };
}

const C = AbpErrorCode;

export const ERRORS = {
  // ABP's names, used as they are.
  invalid_params: abp("invalid_params"),
  internal: abp("internal"),
  not_initialized: abp("not_initialized"),
  unsupported_version: abp("unsupported_version", "api"),
  forbidden: abp("forbidden"),
  idempotency_mismatch: abp("idempotency_mismatch"),
  host_unreachable: abp("host_unreachable"),
  launch_failed: abp("launch_failed"),
  not_resumable: abp("not_resumable"),
  already_live: abp("already_live"),
  unknown_session: abp("unknown_session"),
  no_terminal: abp("no_terminal"),
  stale_request: abp("stale_request"),
  already_resolved: abp("already_resolved"),
  attachment_unavailable: abp("attachment_unavailable"),
  unknown_subagent: abp("unknown_subagent"),
  invalid_target: abp("invalid_target"),
  not_idle: abp("not_idle"),
  unknown_task: abp("unknown_task"),
  task_not_stoppable: abp("task_not_stoppable"),
  capability_missing: abp("capability_missing"),
  topic_home_failed: cove(C.PreconditionFailed, true, "device", "reason"),
  // General (not repeated on every operation).
  module_disabled: cove(C.PreconditionFailed, false, "module"),
  not_found: cove(C.NotFound, false),
  conflict: cove(C.Conflict, false),
  request_in_progress: cove(C.Unavailable, true),
  result_unknown: cove(C.Unavailable, false, "request_id"),
  db_busy: cove(C.Unavailable, true),
  // Pairing and credentials.
  invalid_credentials: cove(C.Forbidden, false),
  credential_revoked: cove(C.Forbidden, false),
  rate_limited: cove(C.Unavailable, true, "retry_after_s"),
  code_invalid: cove(C.PreconditionFailed, false),
  code_expired: cove(C.PreconditionFailed, false),
  setup_not_done: cove(C.PreconditionFailed, false),
  token_expired: cove(C.PreconditionFailed, false),
  token_used: cove(C.PreconditionFailed, false),
  client_outdated: cove(C.UnsupportedVersion, false, "min_version"),
  // Sessions.
  agent_unavailable: cove(C.PreconditionFailed, false, "agent", "device", "reasons"),
  service_not_for_agent: cove(C.PreconditionFailed, false),
  invalid_secret: cove(C.PreconditionFailed, false, "field"),
  service_removed: cove(C.PreconditionFailed, false),
  service_switch_failed: cove(C.Unavailable, true, "service", "reason"),
  worktree_created_session_failed: cove(C.Unavailable, true, "worktree"),
  location_required: cove(C.PreconditionFailed, false, "branch"),
  archived: cove(C.PreconditionFailed, false),
  session_replaced: cove(C.PreconditionFailed, false, "session"),
  // Worktrees and files.
  branch_exists: cove(C.PreconditionFailed, false, "branch"),
  branch_checked_out: cove(C.PreconditionFailed, false, "worktree"),
  is_main_worktree: cove(C.PreconditionFailed, false),
  worktree_has_sessions: cove(C.PreconditionFailed, false, "sessions"),
  repo_has_sessions: cove(C.PreconditionFailed, false, "sessions"),
  uncommitted_changes: cove(C.PreconditionFailed, false, "files"),
  not_a_repo: cove(C.PreconditionFailed, false),
  git_failed: cove(C.Unsupported, false),
  path_denied: cove(C.Forbidden, false),
  read_only_path: cove(C.PreconditionFailed, false),
  file_exists: cove(C.PreconditionFailed, false),
  file_too_large: cove(C.PreconditionFailed, false),
  file_changed: cove(C.Conflict, false, "current_version"),
  // Devices.
  hc_service_not_registered: cove(C.PreconditionFailed, false),
  name_taken: cove(C.Conflict, false),
  is_hub_device: cove(C.PreconditionFailed, false),
  is_current_client: cove(C.PreconditionFailed, false),
  not_installable: cove(C.PreconditionFailed, false),
  not_installed: cove(C.PreconditionFailed, false),
  login_not_supported: cove(C.PreconditionFailed, false),
  setup_in_progress: cove(C.PreconditionFailed, false, "session"),
  // Domain, backups and updates.
  name_too_long: cove(C.InvalidParams, false),
  invalid_settings: cove(C.PreconditionFailed, false, "field"),
  dir_unwritable: cove(C.PreconditionFailed, false, "field"),
  backup_in_progress: cove(C.Conflict, false),
  update_in_progress: cove(C.Conflict, false),
  release_check_failed: cove(C.Unavailable, true, "reason"),
  no_update_available: cove(C.PreconditionFailed, false),
  version_changed: cove(C.PreconditionFailed, false, "available"),
  // Scheduled tasks.
  invalid_rule: cove(C.InvalidParams, false, "reason"),
  no_matching_event: cove(C.PreconditionFailed, false),
  once_done: cove(C.PreconditionFailed, false),
  run_started: cove(C.PreconditionFailed, false),
  device_not_usable: cove(C.Forbidden, false),
  // Plugins.
  library_unreachable: cove(C.Unavailable, true, "reason"),
  plugin_invalid: cove(C.PreconditionFailed, false, "field", "reason"),
  plugin_failed: cove(C.PreconditionFailed, false, "reason"),
  plugin_not_running: cove(C.PreconditionFailed, false, "reason"),
  plugin_timeout: cove(C.Unavailable, false),
  invalid_arguments: cove(C.InvalidParams, false, "reason"),
  // Uploads and downloads.
  attachment_too_large: cove(C.PreconditionFailed, false, "max_bytes"),
  offset_mismatch: cove(C.Conflict, false, "offset"),
  expired: cove(C.NotFound, false),
} as const satisfies Record<string, ErrorSpec>;

export type ErrorName = keyof typeof ERRORS;

/** Errors common to all operations. An operation can also list one to document a specific failure. */
export const GENERAL_ERRORS = [
  "invalid_params",
  "module_disabled",
  "forbidden",
  "not_found",
  "idempotency_mismatch",
  "request_in_progress",
  "result_unknown",
  "conflict",
  "db_busy",
  "internal",
] as const satisfies readonly ErrorName[];

/** Names the CLI reports with their own exit code, whatever their class. */
const OWN_EXIT_CODE: Partial<Record<ErrorName, number>> = { result_unknown: 6 };

const EXIT_CODE_BY_CLASS: Readonly<Record<number, number>> = {
  [C.InvalidParams]: 2,
  [C.NotFound]: 3,
  [C.PreconditionFailed]: 3,
  [C.Unsupported]: 3,
  [C.CapabilityMissing]: 3,
  [C.Conflict]: 3,
  [C.Forbidden]: 4,
  [C.Unavailable]: 5,
  [C.UnsupportedVersion]: 7,
};

/** Whether `name` is one of the names above. */
export function isErrorName(name: string): name is ErrorName {
  return Object.hasOwn(ERRORS, name);
}

/** ABP error code of a Cove or ABP error name. */
export function codeOf(name: string): AbpErrorCode {
  return isErrorName(name) ? ERRORS[name].code : errorCodeOf(name);
}

/** CLI exit code of an error as received: by its name when this version has its own code for it, else by its code's class. */
export function exitCodeOf(name: string, code: number = codeOf(name)): number {
  return (isErrorName(name) ? OWN_EXIT_CODE[name] : undefined) ?? EXIT_CODE_BY_CLASS[code] ?? 1;
}

const HTTP_STATUS_BY_CLASS: Partial<Record<AbpErrorCode, number>> = {
  [C.InvalidParams]: 400,
  [C.NotFound]: 404,
  [C.PreconditionFailed]: 409,
  [C.Unsupported]: 422,
  [C.UnsupportedVersion]: 426,
  [C.Forbidden]: 403,
  [C.Unavailable]: 503,
  [C.Conflict]: 409,
};

const OWN_HTTP_STATUS: Partial<Record<ErrorName, number>> = {
  invalid_credentials: 401,
  credential_revoked: 401,
  rate_limited: 429,
  attachment_too_large: 413,
  expired: 410,
};

/** HTTP status of an error on the HTTP entry points (`{ "error": { name, retryable, ... } }` is the body). */
export function httpStatusOf(name: string): number {
  return (isErrorName(name) ? OWN_HTTP_STATUS[name] : undefined) ?? HTTP_STATUS_BY_CLASS[codeOf(name)] ?? 500;
}

/** ABP's own error names, to keep Cove's from reusing one by accident. */
export const ABP_ERROR_NAMES: ReadonlySet<string> = new Set(Object.values(ERROR_NAMES).flat());
