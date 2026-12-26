// The module's daily work: old events go, and libraries are looked at for new versions.
import type { SqlDatabase } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { CLEANUP_BATCH, CLEANUP_INTERVAL_MS, PLUGIN_EVENTS_KEEP_MS, PLUGIN_LIBRARY_CHECK_MS } from "../../../shared/constants.js";
import { deletePluginEventsBefore } from "../../db/repos/plugin-events.js";
import type { PluginModule } from "./module.js";

export function pluginJobHandlers(module: PluginModule, deps: { readonly db: SqlDatabase; readonly clock: Clock }) {
  const { db, clock } = deps;
  const after = (ms: number) => ({ kind: "again", at: new Date(clock.now().getTime() + ms) }) as const;
  return {
    cleanup_plugin_events: async () => {
      const removed = await deletePluginEventsBefore(db, new Date(clock.now().getTime() - PLUGIN_EVENTS_KEEP_MS), CLEANUP_BATCH);
      return after(removed >= CLEANUP_BATCH ? 0 : CLEANUP_INTERVAL_MS);
    },
    // One that cannot be reached keeps what it had; the next day it is asked again.
    check_plugin_libraries: async () => {
      for (const id of await module.libraries.ids()) if ((await module.libraries.refresh(id)).ok) module.changed(await module.plugins.fromLibrary(id));
      return after(PLUGIN_LIBRARY_CHECK_MS);
    },
  };
}
