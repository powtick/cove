// Who is calling, as the authenticated connection or entry point established it. Nothing here comes from
// the request itself (docs/architecture/operations.md §1, api.md §1.1). Pure: no lookups, no clock.

import type { Caller, CoveActor } from "../../../ops/index.js";

/**
 * The caller behind a request:
 * - `client`: a paired app or the desktop on `/abp` (C);
 * - `agent`: `cove` inside a session, by its locally verified session id (A);
 * - `person`: `cove` in a terminal on a device, without a session id (P);
 * - `task`: a scheduled task inside the hub (T);
 * - `system`: the hub itself (a resume after a service switch).
 */
export type Principal =
  | { readonly kind: "client"; readonly client: string; readonly device: string }
  | { readonly kind: "agent"; readonly session: string; readonly device: string }
  | { readonly kind: "person"; readonly device: string }
  | { readonly kind: "task"; readonly task: string; readonly run: string }
  | { readonly kind: "system" };

/** Which column of the operation table applies to this caller. */
export function callerOf(principal: Principal): Caller | undefined {
  switch (principal.kind) {
    case "client":
      return "client";
    case "agent":
    case "person":
      return "cli";
    case "task":
      return "task";
    case "system":
      return undefined;
  }
}

/** The device the caller is on, when it is on one. */
export function deviceOf(principal: Principal): string | undefined {
  return principal.kind === "client" || principal.kind === "agent" || principal.kind === "person" ? principal.device : undefined;
}

/** True when a person is on the other end: an agent (A) and a task (T) are refused the `human_only` operations. */
export function isPerson(principal: Principal): boolean {
  return principal.kind === "client" || principal.kind === "person";
}

/** The scope request ids are recorded under (tables.md `requests.scope`): `c:`, `s:`, `d:` or `t:`. */
export function requestScopeOf(principal: Principal): string {
  switch (principal.kind) {
    case "client":
      return `c:${principal.client}`;
    case "agent":
      return `s:${principal.session}`;
    case "person":
      return `d:${principal.device}`;
    case "task":
      return `t:${principal.task}`;
    case "system":
      return "system";
  }
}

/** Who did it, as the gateway stamps it into `ext._cove` and writes it to the audit log. */
export function actorOf(principal: Principal): CoveActor {
  switch (principal.kind) {
    case "client":
      return { kind: "device", device: principal.device, client: principal.client };
    case "person":
      return { kind: "device", device: principal.device };
    case "agent":
      return { kind: "agent", session: principal.session };
    case "task":
      return { kind: "task", task: principal.task, run: principal.run };
    case "system":
      return { kind: "system" };
  }
}
