// Stable identifiers and inputs shared by the contract suites and their in-process fixtures.
import { type OpName, SETTING_DEFAULTS, type ServiceSwitchReceipt, type Topic } from "../../src/ops/index.js";

export const clientRelease = (version: string) => ({
  ios: { version },
  desktop: { version, target: "macos-arm64" as const, size: 1234, sha256: "e".repeat(64) },
});

const id = (n: number) => `0190a8f0-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

export const ids = {
  owner: id(1),
  other: id(2),
  hub: id(5),
  personalDevice: id(6),
  linuxDevice: id(7),
  otherDevice: id(8),
  ownerClient: id(9),
  ownerSecondClient: id(10),
  otherClient: id(11),
  phoneClient: id(12),
  personalHost: id(13),
  linuxHost: id(14),
  workspace: id(15),
  plainWorkspace: id(16),
  mainWorktree: id(17),
  idleWorktree: id(18),
  session: id(19),
  archivedSession: id(20),
  otherSession: id(21),
  service: id(23),
  task: id(24),
  pausedTask: id(25),
  watch: id(27),
  completedRequest: id(28),
  request: id(29),
  secondRequest: id(30),
  otherHost: id(31),
  recipient: id(32),
  taskRun: id(34),
  queuedFirst: id(35),
  queuedSecond: id(36),
  recoveredWorktree: id(37),
  secondSession: id(38),
  inFlightSession: id(39),
  launch: id(40),
  recipientClient: id(41),
  secondService: id(44),
  model: id(49),
  secondModel: id(50),
  secondTaskRun: id(46),
  queuedRun: id(53),
  auditEntry: id(47),
  secondAuditEntry: id(48),
  plugin: id(60),
  secondPlugin: id(61),
  pluginLibrary: id(62),
  secondPluginLibrary: id(63),
  pluginEvent: id(64),
  secondPluginEvent: id(65),
  pluginLogin: id(66),
  topic: id(67),
  secondTopic: id(68),
  inboxEntry: id(69),
  secondInboxEntry: id(70),
  missing: id(99),
} as const;

export const now = "2030-01-07T08:00:00.000Z";
export const switchReceipts: ServiceSwitchReceipt[] = [
  { id: id(52), at: now, input_id: "refused", target: { service: null }, outcome: "failed", reason: "launch_failed" },
  { id: id(51), at: now, input_id: "accepted", target: { service: ids.service, model: "fixture-model" }, outcome: "switched" },
];
export const later = "2030-01-07T09:00:00.000Z";
export const newerVersion = "9.1.0";
export const agent = "echo";
export const modelAgent = "claude-code";
export const installableAgent = "fixture-installable";
export const manualOnlyAgent = "fixture-manual-only";
export const path = {
  home: "/fixture/home",
  repo: "/fixture/home/project",
  file: "/fixture/home/project/readme.txt",
  newFile: "/fixture/home/project/new.txt",
  bigFile: "/fixture/home/project/big.txt",
  addedRepo: "/fixture/home/another",
  privateAlias: "/fixture/home/project/private-link",
  outside: "/fixture/elsewhere/readme.txt",
} as const;
export const version = 1;
export const deviceName = "Fixture workstation";
export const domainName = "Fixture domain";
export const branch = "fixture/new";
export const prefs = { pending: false, done: true, error: true, sound: false };
export const defaults = { pending: true, done: true, error: true, sound: true };
export const backup = { ...SETTING_DEFAULTS.backup, path: "/fixture/home/backups" };
export const connection = SETTING_DEFAULTS.connection;
export const rule = { kind: "daily", time: "09:00" } as const;
export const trigger = { kind: "schedule", rule, timezone: "UTC" } as const;
export const taskAction = { kind: "send", session: ids.session, prompt: "fixture input", attachments: [] } as const;
export const modelFields = { name: "fixture-model", context_window: 65536, efforts: [], default_effort: null, image_input: false };
export const serviceKey = "fixture-secret-4827";

export type Block = "B1" | "B2" | "B3" | "B4" | "B5" | "B6" | "B7" | "B8" | "B9" | "B10" | "M6";
export type Actor = "owner" | "owner_second" | "other" | "recipient" | "phone" | "owner_cli" | "owner_agent" | "owner_task";
export type Variant =
  | "empty"
  | "backup_running"
  | "branch_gone"
  | "dirty_worktree"
  | "launch_fails_in_untouched_worktree"
  | "launch_fails_in_touched_worktree"
  | "removed_service"
  | "task_once_done"
  | "previous_run_active"
  | "same_request_pending"
  | "stale_device_version"
  | "no_update"
  | "in_flight_launch"
  | "hub_upgrade_fails"
  | "notify_pending";

export type Seed =
  | { readonly kind: "standard" }
  | { readonly kind: "gateway" }
  | { readonly kind: "request_recovery" }
  | { readonly kind: "topic"; readonly topic: Topic }
  | { readonly kind: "pagination"; readonly op: OpName }
  | { readonly kind: "variant"; readonly variant: Variant };

export const standard: Seed = { kind: "standard" };
export const variant = (name: Variant): Seed => ({ kind: "variant", variant: name });
