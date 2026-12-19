// `_cove/node/create_join` and `_cove/node/remove` (docs/architecture/api.md §3.4, tables.md §4 “Remove node”).
// Removing a node revokes its credential, archives its active sessions, runs “Device wrap-up”, and keeps the `nodes`
// row so re-joining the same hardware revives the original `device_id` and `host_id`. Closing the sessions in the
// hosted store and cutting the node off follow the transaction (`remove_nodes`, `nodes/retire.ts`).
import type { OpParams, OpResult } from "../../ops/index.js";
import { JOIN_CODE_TTL_MS } from "../../shared/constants.js";
import { issueCode } from "../auth/one-time.js";
import { revokeNodeCredentials } from "../db/repos/credentials.js";
import { finishDevices, lockDevice } from "../db/repos/devices.js";
import { markNodeRemoved } from "../db/repos/nodes.js";
import { archiveNodeSessions } from "../db/repos/session-writes.js";
import { joinCommand, windowsJoinCommand } from "../nodes/install.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { type Caller, commitTx, type Effects, type Handled, type HandlerDeps } from "./context.js";
import { removeUpdateTarget } from "./updates.js";

export interface NodeJoinDeps extends HandlerDeps {
  readonly randomBytes: (count: number) => Uint8Array;
}

/** `_cove/node/create_join`: issues a 10-minute one-time join token. */
export async function nodeCreateJoin(deps: NodeJoinDeps, caller: Caller, params: OpParams<"node/create_join">): Promise<Outcome<Handled<OpResult<"node/create_join">>>> {
  const client = caller.client;
  if (!client) return refuse("forbidden");
  const primaryAddr = deps.hub.addrs[0];
  if (primaryAddr === undefined) return refuse("internal");
  const input = { addr: primaryAddr, fingerprint: deps.hub.fingerprint };
  const command = joinCommand(input);
  const windowsCommand = windowsJoinCommand(input);
  const issuer = { client, request_id: params.request_id };
  const issued = await commitTx(deps)((tx) => issueCode(tx, { ...deps, issuer }, "node_join", JOIN_CODE_TTL_MS, deps.clock.now()));
  return ok({ result: { command, windows_command: windowsCommand, token: issued.code, expires_at: issued.expires_at.toISOString() } });
}

/**
 * `_cove/node/remove`: revokes the node's credential, archives its active sessions and runs “Device wrap-up” in one
 * transaction in lock order (`devices` → `nodes` → `clients` → `credentials` → `sessions`). Re-joining the
 * same machine later revives the original `device_id` and `host_id`. A repeated `request_id` never gets here: the
 * gateway answers what the first call got.
 */
export async function nodeRemove(deps: HandlerDeps, _caller: Caller, params: OpParams<"node/remove">): Promise<Outcome<Handled<OpResult<"node/remove">>>> {
  const now = deps.clock.now();
  const outcome = await refusal(() =>
    commitTx(deps)(async (tx) => {
      const device = await lockDevice(tx, params.device);
      if (device === undefined || device.removed_at !== null) throw new Refused("not_found");
      if (device.is_hub) throw new Refused("is_hub_device");
      if (!(await markNodeRemoved(tx, device.id, now))) throw new Refused("not_found");
      await revokeNodeCredentials(tx, device.id, now);
      const ended = await archiveNodeSessions(tx, device.id, now);
      await finishDevices(tx, [device.id], now);
      return ok({ ended, updatedRound: await removeUpdateTarget(tx, device.id, now) });
    }),
  );
  if (!outcome.ok) return outcome;
  const { ended, updatedRound } = outcome.value;
  const effects: Effects = {
    devices: [params.device],
    remove_nodes: [params.device],
    ...(updatedRound && { domain: true }),
    ...(ended.length > 0 ? { sessions: ended } : {}),
  };
  return ok({ result: { ended_sessions: ended.length }, effects });
}
