// `_cove/device/list|get|rename` (docs/architecture/api.md §3.4). Views are built per caller (`hub/devices/view.ts`).
import type { Device, OpParams, OpResult } from "../../ops/index.js";
import { SQL_STATE, type SqlRunner, sqlStateOf } from "../../platform/db.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { agentsOf } from "../db/repos/agents.js";
import { activeClients } from "../db/repos/clients.js";
import { getDevice, listDevices, renameDevice, type StoredDevice } from "../db/repos/devices.js";
import { activeNodes } from "../db/repos/nodes.js";
import { latestNodeProgress } from "../db/repos/updates.js";
import { type DeviceFacts, deviceView, type Viewer } from "../devices/view.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { type Caller, commitTx, type Handled, type HandlerDeps, jsonObject } from "./context.js";

/** The views of these devices for one caller, in the same order: a fixed number of queries for the whole page. */
export async function deviceViews(deps: HandlerDeps, db: SqlRunner, rows: readonly StoredDevice[], viewer: Viewer): Promise<Device[]> {
  const ids = rows.map((r) => r.id);
  const [nodes, clients, agents] = [await activeNodes(db, ids), await activeClients(db, ids), await agentsOf(db, ids)];
  const progress = await latestNodeProgress(db, ids);
  return rows.map((row) => {
    const node = nodes.get(row.id);
    const live = deps.live.node(row.id);
    const step = progress.get(row.id);
    // State and reason come from one report: the node's own while it is online, else its row in the latest round.
    const update = live?.update === undefined ? { update: step?.state, update_error: step?.error_name ?? undefined } : {};
    const facts: DeviceFacts = {
      device: row,
      node,
      node_live: { online: false, ...live, resources: deps.live.resources.get(row.id), ...update },
      agents: agents.get(row.id) ?? [],
      clients: (clients.get(row.id) ?? []).map((c) => ({ ...c, paired_at: c.created_at, online: deps.live.clientOnline(c.id) })),
      hub: row.is_hub ? { version: deps.hub.version, install: deps.hub.install } : undefined,
    };
    return deviceView(facts, viewer);
  });
}

export async function deviceList(deps: HandlerDeps, caller: Caller, params: OpParams<"device/list">): Promise<Outcome<Handled<OpResult<"device/list">>>> {
  const cursor = deps.cursor("devices");
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT;
  const rows = await listDevices(deps.db, params.after, limit + 1);
  const page = rows.slice(0, limit);
  const items = await deviceViews(deps, deps.db, page, caller);
  const last = page.at(-1);
  return ok({ result: rows.length > limit && last !== undefined ? { items, next: last.id, cursor } : { items, cursor } });
}

export async function deviceGet(deps: HandlerDeps, caller: Caller, params: OpParams<"device/get">): Promise<Outcome<Handled<OpResult<"device/get">>>> {
  const row = await getDevice(deps.db, params.device);
  if (row === undefined) return refuse("not_found");
  const [device] = await deviceViews(deps, deps.db, [row], caller);
  return device === undefined ? refuse("not_found") : ok({ result: { device } });
}

export async function deviceRename(deps: HandlerDeps, caller: Caller, params: OpParams<"device/rename">): Promise<Outcome<Handled<OpResult<"device/rename">>>> {
  const name = params.name.trim();
  if (name === "") return refuse("invalid_params");
  let outcome: Awaited<ReturnType<typeof renameDevice>>;
  try {
    outcome = await commitTx(deps)((tx) => renameDevice(tx, params.device, name, params.version, deps.clock.now()));
  } catch (error) {
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation) return refuse("name_taken");
    throw error;
  }
  const row = await getDevice(deps.db, params.device);
  if (outcome === "not_found" || row === undefined) return refuse("not_found");
  const [device] = await deviceViews(deps, deps.db, [row], caller);
  if (device === undefined) return refuse("not_found");
  if (outcome === "conflict") return refuse("conflict", { current: jsonObject(device) });
  const { rows } = await deps.db.query(
    `select t.id from session_topics t join sessions s on s.id=t.main_session
  where s.node_device_id=$1 or t.repos @> jsonb_build_array(jsonb_build_object('device',$1::text))`,
    [device.id],
  );
  return ok({ result: { device }, effects: { devices: [device.id], topics: rows.map((row) => String(row.id)) } });
}
