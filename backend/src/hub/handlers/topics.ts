// What the B5 topics carry (docs/architecture/api.md §4.2): `devices`, `domain` and `device_resources`. Each
// function gives the `_cove/changed` body without its cursor; the gateway numbers it (`watch/log.ts`) and sends it
// to the subscribed connections. Each connection marks its own client and device on the way out (`publish.ts`).
import type { Resources } from "../../shared/schemas/device.js";
import { devicesInUse } from "../db/repos/devices.js";
import type { Change } from "../watch/log.js";
import { type HandlerDeps, jsonObject } from "./context.js";
import { deviceViews } from "./devices.js";
import { loadDomain } from "./domain.js";

/** `devices` after these devices changed (renamed, a node or client came or went, an update moved on): the ones still in use and a remove for the ones that are gone. */
export async function devicesChange(deps: HandlerDeps, ids: readonly string[]): Promise<Change> {
  const rows = await devicesInUse(deps.db, ids);
  const kept = new Set(rows.map((r) => r.id));
  const removes = [...new Set(ids)].filter((id) => !kept.has(id));
  const views = await deviceViews(deps, deps.db, rows, {});
  return {
    topic: "devices",
    ...(views.length > 0 ? { upserts: views.map(jsonObject) } : {}),
    ...(removes.length > 0 ? { removes } : {}),
  };
}

/** `domain`: the whole domain again (settings, backup state, update). */
export async function domainChange(deps: HandlerDeps): Promise<Change> {
  return { topic: "domain", value: jsonObject(await loadDomain(deps)) };
}

/** `device_resources`: only the samples that changed, by device id (`ResourceBoard.record`, or `snapshot` on subscribing). */
export function resourcesChange(samples: Readonly<Record<string, Resources>>): Change {
  return { topic: "device_resources", value: jsonObject(samples) };
}
