// The gateway's decision for one request: may it go ahead, does the hub answer it, or is it refused
// (docs/architecture/operations.md §1, api.md §2, §3.1). Pure: the facts it needs are read first and
// passed in; nothing here reaches the database or the clock.

import { type Ext, METHOD_CATEGORIES, type MethodCategory, TERMINAL_INPUT_CATEGORY } from "@agent-bridge/protocol";

import { ABP_POLICY, type AbpPolicy, type ErrorName, OPS, type OpName, opMethod, type Stamp } from "../../../ops/index.js";
import { patchesCove } from "../../stamp.js";
import { callerOf, isPerson, type Principal } from "./principal.js";

/** How far a client connection has got through the handshake. */
export type Stage = "fresh" | "initialized" | "ready";

export type Decision =
  /** Let the aggregator have it, with these stamps written into `ext._cove`. */
  | { readonly kind: "pass"; readonly stamps: readonly Stamp[]; readonly category?: MethodCategory }
  /** The hub answers it itself. */
  | { readonly kind: "hub"; readonly category?: MethodCategory }
  | { readonly kind: "refuse"; readonly error: ErrorName; readonly category?: MethodCategory; readonly instead?: string }
  /** Not a method this hub knows. */
  | { readonly kind: "unknown" };

const POLICIES: ReadonlyMap<string, AbpPolicy> = new Map(Object.entries(ABP_POLICY));
const CATEGORIES: ReadonlyMap<string, MethodCategory> = new Map(Object.entries(METHOD_CATEGORIES));

/**
 * `session/set_meta` carries a patch of the session's `ext`, so a `_cove` key in it would overwrite or
 * delete what the gateway wrote: it is refused instead of dropped (api.md §1.5).
 */
const EXT_PATCH_METHODS: ReadonlySet<string> = new Set(["session/set_meta"]);

const HELLO = opMethod("hello");

/** What a connection may call before `initialize` and `_cove/hello` are done (api.md §2). */
export function admits(stage: Stage, method: string): boolean {
  if (stage === "ready") return true;
  if (stage === "fresh") return method === "initialize" || method === "ping";
  return method === "initialize" || method === "ping" || method === HELLO;
}

export interface AbpRequest {
  readonly method: string;
  readonly stage: Stage;
  readonly principal: Principal;
  /** `ext` as the request carries it. */
  readonly ext?: Ext;
}

/** What to do with an ABP method a client or the CLI sent. */
export function decideAbp(request: AbpRequest): Decision {
  const { method, stage } = request;
  const policy = POLICIES.get(method);
  if (policy === undefined) return { kind: "unknown" };
  const category = CATEGORIES.get(method);
  if (!admits(stage, method)) return refuse("not_initialized", category);
  if (policy.kind === "reject") return { kind: "refuse", error: "forbidden", ...(category === undefined ? {} : { category }), ...(policy.instead === undefined ? {} : { instead: policy.instead }) };
  if (policy.kind === "gateway") return { kind: "hub", ...(category === undefined ? {} : { category }) };
  if (EXT_PATCH_METHODS.has(method) && patchesCove(request.ext)) return refuse("forbidden", category);
  return { kind: "pass", stamps: policy.stamps, ...(category === undefined ? {} : { category }) };
}

/** Terminal input frames are not requests; they need a ready connection like the rest. */
export function decideTerminalInput(stage: Stage): Decision {
  return stage === "ready" ? { kind: "pass", stamps: [], category: TERMINAL_INPUT_CATEGORY } : refuse("not_initialized", TERMINAL_INPUT_CATEGORY);
}

export interface OpRequest {
  readonly op: OpName;
  readonly stage: Stage;
  readonly principal: Principal;
}

/** What to do with a `_cove/*` operation. The hub answers every one of them itself; a paired client may do anything in the domain. */
export function decideOp(request: OpRequest): Decision {
  const { op, stage, principal } = request;
  const spec = OPS[op];
  if (!admits(stage, opMethod(op))) return refuse("not_initialized");
  const caller = callerOf(principal);
  if (caller !== undefined && !spec.callers.includes(caller)) return refuse("forbidden");
  if (spec.human_only && !isPerson(principal)) return refuse("forbidden");
  return { kind: "hub" };
}

function refuse(error: ErrorName, category?: MethodCategory): Decision {
  return { kind: "refuse", error, ...(category === undefined ? {} : { category }) };
}
