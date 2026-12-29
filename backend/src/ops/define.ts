// How one `_cove` operation is declared (docs/architecture/operations.md §2). The table key is the operation
// name, `resource/action`; on the wire the method is `_cove/` + name.
import type * as z from "zod";

import type { ErrorName } from "./errors.js";

import type { HubModule } from "./modules.js";

/** Operation names: lower-case segments with underscores, at least two (`task/create`). */
export const OP_NAME_RE = /^[a-z][a-z0-9_]*(\/[a-z][a-z0-9_]*)+$/;
/** Error and event names: snake_case. */
export const SNAKE_NAME_RE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
/** Prefix of every Cove method on `/abp`. */
export const COVE_PREFIX = "_cove/";

/** What the caller must be allowed (api.md §1.2): an operation with no scope works on the whole domain; `self` only on the calling client's own things. */
export type Scope = "self";

/** Who may call: `client` (desktop, iOS), `cli` (agents in sessions, the CLI on a device), `task` (scheduled tasks). */
export type Caller = "client" | "cli" | "task";

export type Milestone = "M1" | "M2" | "M3" | "M4" | "M5" | "M6" | "M7" | "M8" | "M9";

export interface OpSpec<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  readonly module: HubModule | null;
  readonly description: string;
  readonly params: P;
  readonly result: R;
  /** Include a shared name from `GENERAL_ERRORS` when this operation has its own reason to return it. */
  readonly errors: readonly ErrorName[];
  readonly scope: readonly Scope[];
  /** The only caller check. Every CLI command is available with or without a session ID. */
  readonly callers: readonly Caller[];
  /** Takes `{ after?, limit? }` and returns `{ items, next? }`. */
  readonly paged: boolean;
  /** The topic a client subscribes to after reading this list: the result carries `cursor`. */
  readonly topic?: Topic;
  readonly milestone: Milestone;
  /** Written to the audit log: every write except marks of what the caller has seen or where they are. */
  readonly audit: boolean;
  /** The result carries a secret (a code or token): it is not kept for a later call with the same `request_id`. */
  readonly secret_result: boolean;
  /** Waiting for the owner's confirmation; may still change. */
  readonly provisional: boolean;
}

/** Topics of `_cove/watch` (docs/architecture/api.md §4.2). */
export const TOPIC_NAMES = ["sessions", "devices", "device_resources", "domain", "worktrees", "services", "tasks", "task_runs", "plugins", "plugin_events", "session_topics", "inbox"] as const;
export type Topic = (typeof TOPIC_NAMES)[number];

type Defaulted = "module" | "errors" | "scope" | "paged" | "secret_result" | "provisional";
export type OpInput<P extends z.ZodType, R extends z.ZodType> = Omit<OpSpec<P, R>, Defaulted> & Partial<Pick<OpSpec<P, R>, Defaulted>>;

/** Declares one operation; the type keeps the exact zod types so callers infer params and results. */
export function defineOp<const P extends z.ZodType, const R extends z.ZodType>(spec: OpInput<P, R>): OpSpec<P, R> {
  return { module: null, errors: [], scope: [], paged: false, secret_result: false, provisional: false, ...spec };
}

/** The wire method of an operation. */
export function opMethod(name: string): string {
  return `${COVE_PREFIX}${name}`;
}
