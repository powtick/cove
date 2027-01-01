// Stable UI text for wire errors. Do not render server exception messages, stderr, or raw error codes.

import { errorSentence, type Translate } from "../shared";
import type { OpError } from "./ops-state";

// Definite refusals explain why the action cannot be performed. Delivery failures
// keep the message-specific wording (including the device name) below.
const REFUSAL_KEYS: Readonly<Record<string, string>> = {
  action_unavailable: "errors.readOnly",
  agent_unavailable: "errors.agentUnavailable",
  already_live: "errors.alreadyLive",
  capability_missing: "errors.readOnly",
  command_interactive: "errors.commandInteractive",
  command_unknown: "errors.commandUnknown",
  config_busy: "errors.configBusy",
  dialog_gone: "errors.cardUnconfirmed",
  interaction_resolving: "errors.cardSubmitting",
  input_not_editable: "errors.inputNotEditable",
  interaction_pending: "errors.interactionPending",
  launch_failed: "errors.launchFailed",
  not_found: "errors.notFound",
  not_resumable: "errors.notResumable",
  not_working: "errors.notWorking",
  persist_not_confirmed: "errors.persistNotConfirmed",
  preview_stale: "errors.previewStale",
  service_not_for_agent: "errors.serviceNotForAgent",
  service_removed: "errors.serviceRemoved",
  stale_request: "errors.staleRequest",
  unknown_input: "errors.notFound",
  unknown_interaction: "errors.notFound",
  unknown_session: "errors.notFound",
  unknown_turn: "errors.notFound",
  queue_paused: "errors.queuePaused",
  unsupported_version: "detail.readUnsupported",
  untested_version: "detail.readUntested",
  version_unknown: "detail.readVersionUnknown",
};

const ERROR_KEYS: Readonly<Record<string, string>> = {
  ...REFUSAL_KEYS,
  agent_unreachable: "errors.agent",
  archived: "errors.archived",
  attachment_unavailable: "errors.attachment",
  bad_response: "errors.response",
  branch_exists: "errors.branchExists",
  busy: "errors.busy",
  conflict: "errors.conflict",
  topic_home_import: "topics.homeImport",
  topic_replaced: "topics.replaced",
  topic_replaced_kept: "topics.replacedKept",
  connection_lost: "errors.connection",
  delivery_unconfirmed: "sendFailure.unconfirmed",
  delivery_unknown: "sendFailure.unconfirmed",
  device_not_usable: "errors.deviceNotUsable",
  file_exists: "errors.fileExists",
  forbidden: "errors.permission",
  git_failed: "errors.gitFailed",
  host_unreachable: "errors.device",
  invalid_rule: "errors.invalidRule",
  not_connected: "errors.connection",
  not_idle: "errors.notIdle",
  once_done: "errors.onceDone",
  queue_full: "errors.queueFull",
  in_flight: "detail.checkingResult",
  name_too_long: "devices.nameTooLong",
  pending: "detail.checkingResult",
  path_denied: "newSession.pathDenied",
  permission_denied: "errors.permission",
  picture_unreadable: "errors.picture",
  pg_dump_failed: "errors.backup",
  read_only: "detail.readOnly",
  no_matching_event: "eventsUI.none",
  run_started: "errors.runStarted",
  send_failed: "errors.sendFailed",
  adapter_failed: "errors.sendFailed",
  timed_out: "errors.timeout",
  worktree_created_session_failed: "errors.worktreeKept",
};

const RETRYABLE_ERRORS = new Set(["timed_out", "connection_lost", "not_connected", "host_unreachable", "not_idle"]);

export function isRetryableReason(name: string) {
  return RETRYABLE_ERRORS.has(name);
}

const STOP_KEYS: Readonly<Record<string, string>> = {
  unknown_task: "errors.unknownTask",
  task_not_stoppable: "errors.taskNotStoppable",
  invalid_target: "errors.stopInvalidTarget",
  capability_missing: "errors.stopAllUnavailable",
};

/** A stop failure, delivery failure and read error can share a wire code but require different wording. */
export function backgroundError(t: Translate, reason: string, fallback: string) {
  if (fallback === "errors.cannotStop") {
    const key = Object.hasOwn(STOP_KEYS, reason) ? STOP_KEYS[reason] : undefined;
    return t(key ?? fallback);
  }
  if (reason === "not_idle") return t("errors.agentNotIdle");
  if (reason === "capability_missing") return t(fallback === "errors.cannotSend" ? "errors.readOnly" : fallback);
  if (reason === "archived") return t("errors.readOnly");
  if (Object.hasOwn(ERROR_KEYS, reason)) return operationError(t, reason);
  return errorSentence(t, reason, fallback);
}

const HOME_CAUSES: Readonly<Record<string, string>> = {
  EACCES: "topics.homeAccess",
  EPERM: "topics.homeAccess",
  already_exists: "topics.homeExists",
  EEXIST: "topics.homeExists",
  git_init: "topics.homeGit",
  git_commit: "topics.homeGit",
  invalid_reply: "topics.homeReply",
  missing_home: "topics.homeMissing",
  ENOENT: "topics.homeMissing",
  ENOSPC: "topics.homeNoSpace",
  EDQUOT: "topics.homeNoSpace",
  source_changed: "topics.homeChanged",
  verification_failed: "topics.homeMismatch",
  invalid_offset: "topics.homeMismatch",
  register_failed: "topics.homeRegistration",
  interrupt_failed: "topics.homeRunning",
  still_running: "topics.homeRunning",
  invalid_path: "topics.homeUnsafe",
  unsupported_entry: "topics.homeUnsafe",
  unsafe_directory: "topics.homeUnsafe",
  io_error: "topics.homeIO",
  short_read: "topics.homeIO",
  short_write: "topics.homeIO",
  EIO: "topics.homeIO",
  EROFS: "topics.homeIO",
};

export function operationError(t: Translate, reason: OpError): string {
  if (typeof reason !== "string") {
    if (reason.key === "topics.homeOld") return t(reason.key, reason);
    const cause = Object.hasOwn(HOME_CAUSES, reason.reason) && HOME_CAUSES[reason.reason];
    return cause ? t(reason.key, { reason: t(cause) }) : t("topics.homeNotReady");
  }
  return t(ERROR_KEYS[reason] ?? "errors.generic");
}

/** A message's own delivery problem. Only the details disclose the wire code. */
const SEND_REASONS: Readonly<Record<string, string>> = {
  store_failed: "recovering",
  delivery_unknown: "unknown",
  delivery_unconfirmed: "unknown",
  result_unknown: "unknown",
  connection_lost: "unknown",
  timed_out: "unknown",
  bad_response: "unknown",
  delivery_timeout: "timeout",
  not_connected: "timeout",
  host_unreachable: "offline",
  attachment_unavailable: "attachment",
  queue_full: "queueFull",
  busy: "busy",
  not_idle: "busy",
  forbidden: "permission",
  permission_denied: "permission",
  read_only: "permission",
};

export function sendFailure(t: Translate, code: string, vars: { machine: string; agent: string }): string {
  if (Object.hasOwn(REFUSAL_KEYS, code)) return operationError(t, code);
  return t(`sendFailure.${SEND_REASONS[code] ?? "rejected"}`, vars);
}
