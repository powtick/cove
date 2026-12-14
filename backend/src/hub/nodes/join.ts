// `POST /node/join`: a node trades a one-time join token for its own credential (docs/architecture/api.md §5.2,
// tables.md `nodes`, `one_time_tokens`; lock order “Node joining”). Pure: the caller loads the rows, applies the plan
// in one transaction and marks the token used with the guarded update, so two joins with one token cannot both win.
import type { ErrorName } from "../../ops/index.js";
import { type DevicePick, type DeviceRow, pickByHardware } from "../auth/device-pick.js";

export interface JoinToken {
  readonly state: "pending" | "used";
  readonly expires_at_ms: number;
}

export interface JoinFacts {
  /** The `node_join` token whose hash matches, if any. */
  readonly token?: JoinToken | undefined;
  readonly now_ms: number;
  readonly hostname: string;
  readonly hardware_id?: string | undefined;
  readonly active_by_hardware?: DeviceRow | undefined;
  readonly removed_by_hardware?: DeviceRow | undefined;
  /** Lower-cased names of devices in use. */
  readonly taken_names: ReadonlySet<string>;
  /** The `nodes` row of the device the pick lands on, looked up by the caller for `use` and `revive` picks. */
  readonly node_of: (deviceId: string) => { readonly host_id: string; readonly removed: boolean } | undefined;
  readonly new_ids: { readonly host: string; readonly credential: string };
}

export type NodePick =
  /** Same device as before: keep its `host_id`, so old sessions still point at it. */
  { readonly kind: "revive"; readonly host_id: string; readonly was_active: boolean } | { readonly kind: "create"; readonly host_id: string };

export type JoinDecision =
  | { readonly ok: false; readonly error: Extract<ErrorName, "token_expired" | "token_used"> }
  | {
      readonly ok: true;
      readonly device: DevicePick;
      readonly node: NodePick;
      readonly credential: string;
    };

/** An unknown token reads as expired: the answer says nothing about which tokens exist. */
export function decideJoin(facts: JoinFacts): JoinDecision {
  const token = facts.token;
  if (token === undefined) return { ok: false, error: "token_expired" };
  if (token.state === "used") return { ok: false, error: "token_used" };
  if (token.state !== "pending" || facts.now_ms >= token.expires_at_ms) return { ok: false, error: "token_expired" };
  const device = pickByHardware({
    hardware_id: facts.hardware_id,
    wanted_name: facts.hostname,
    active: facts.active_by_hardware,
    removed: facts.removed_by_hardware,
    taken_names: facts.taken_names,
  });
  const existing = device.kind === "create" ? undefined : facts.node_of(device.id);
  const node: NodePick = existing === undefined ? { kind: "create", host_id: facts.new_ids.host } : { kind: "revive", host_id: existing.host_id, was_active: !existing.removed };
  return { ok: true, device, node, credential: facts.new_ids.credential };
}
