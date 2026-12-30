// Job kind names persisted in `jobs.kind` (docs/architecture/tables.md §3.1). Pure.
import { JOB_RETRY_FIRST_MS, JOB_RETRY_MAX_MS } from "../../shared/constants.js";

export const JOB_KINDS = {
  backup_daily: "backup_daily",
  cleanup_uploads: "cleanup_uploads",
  cleanup_requests: "cleanup_requests",
  cleanup_tokens: "cleanup_tokens",
  cleanup_audit: "cleanup_audit",
  cleanup_terminal_log: "cleanup_terminal_log",
  cleanup_migration_backups: "cleanup_migration_backups",
  update_round: "update_round",
  task_due: "task_due",
  turn_report: "turn_report",
  topic_close: "topic_close",
  topic_home: "topic_home",
  cleanup_task_runs: "cleanup_task_runs",
  push_send: "push_send",
  push_withdraw: "push_withdraw",
  push_escalate: "push_escalate",
  cleanup_notifications: "cleanup_notifications",
  cleanup_inbox: "cleanup_inbox",
  cleanup_plugin_events: "cleanup_plugin_events",
  check_plugin_libraries: "check_plugin_libraries",
} as const;

export type JobKind = (typeof JOB_KINDS)[keyof typeof JOB_KINDS];

/** Recurring jobs have one row per kind. */
export const SINGLE_KEY = "";
export const CLEANUP_KINDS = [
  JOB_KINDS.cleanup_uploads,
  JOB_KINDS.cleanup_requests,
  JOB_KINDS.cleanup_tokens,
  JOB_KINDS.cleanup_audit,
  JOB_KINDS.cleanup_terminal_log,
  JOB_KINDS.cleanup_migration_backups,
] as const;
export type RecurringKind = typeof JOB_KINDS.backup_daily | (typeof CLEANUP_KINDS)[number];

/** After a failure wait `first_ms`, doubling up to `max_ms`. Recurring jobs have no fixed attempt limit. */
export interface RetryRule {
  readonly first_ms: number;
  readonly max_ms: number;
  readonly attempts?: number;
}

const RECURRING: RetryRule = { first_ms: JOB_RETRY_FIRST_MS, max_ms: JOB_RETRY_MAX_MS };
const PUSH_RETRY: RetryRule = { ...RECURRING, attempts: 8 };
export const RETRY = {
  push_send: PUSH_RETRY,
  push_withdraw: PUSH_RETRY,
  push_escalate: PUSH_RETRY,
  cleanup_notifications: RECURRING,
  cleanup_inbox: RECURRING,
  task_due: RECURRING,
  turn_report: RECURRING,
  topic_close: RECURRING,
  topic_home: RECURRING,
  cleanup_task_runs: RECURRING,
  cleanup_plugin_events: RECURRING,
  check_plugin_libraries: RECURRING,
  backup_daily: RECURRING,
  cleanup_uploads: RECURRING,
  cleanup_requests: RECURRING,
  cleanup_tokens: RECURRING,
  cleanup_audit: RECURRING,
  cleanup_terminal_log: RECURRING,
  cleanup_migration_backups: RECURRING,
} satisfies Partial<Record<JobKind, RetryRule>>;
export type HandledKind = keyof typeof RETRY;

export type RetryDecision = { readonly give_up: true } | { readonly give_up: false; readonly at_ms: number };

/** What to do after the `attempts`-th failure (1 for the first) at `nowMs`, before the deadline if set. */
export function retryAfter(rule: RetryRule, attempts: number, nowMs: number, deadlineMs: number | null): RetryDecision {
  if (rule.attempts !== undefined && attempts >= rule.attempts) return { give_up: true };
  const at = nowMs + Math.min(rule.max_ms, rule.first_ms * 2 ** Math.max(0, attempts - 1));
  return deadlineMs !== null && at >= deadlineMs ? { give_up: true } : { give_up: false, at_ms: at };
}
