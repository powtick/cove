// The order a transaction locks tables in (docs/architecture/tables.md §4), and within a table by primary key.
// Repositories that take several tables in one transaction follow it; tests check each multi-table transaction.

export const LOCK_ORDER = [
  "domain_settings",
  "devices",
  "nodes",
  "clients",
  "credentials",
  "one_time_tokens",
  "providers",
  "provider_models",
  "session_topics",
  "topic_homes",
  "sessions",
  "session_switches",
  "tasks",
  "task_runs",
  "files",
  "domain_profiles",
  "uploads",
  "file_uses",
  "plugin_libraries",
  "plugins",
  "plugin_events",
  "plugin_approvals",
  "updates",
  "update_targets",
  "backups",
  "push_registrations",
  "notifications",
  "notification_deliveries",
  "notification_receipts",
  "inbox_entries",
  "device_agents",
  "device_workspaces",
  "turn_reports",
  "delegations",
  "requests",
  "jobs",
  "audit_log",
] as const;

export type LockedTable = (typeof LOCK_ORDER)[number];

/** Whether `tables`, in the order a transaction touches them, follow `LOCK_ORDER` (a table may repeat). */
export function followsLockOrder(tables: readonly LockedTable[]): boolean {
  let last = -1;
  for (const table of tables) {
    const at = LOCK_ORDER.indexOf(table);
    if (at < last) return false;
    last = at;
  }
  return true;
}
