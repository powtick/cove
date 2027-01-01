// Plugin RPCs can arrive before there is a client. Publish only after the database commit.
import { runDetached } from "../../../shared/detached.js";
import { sessionLocation } from "../../db/repos/session-location.js";
import type { Gateway } from "../../gateway/gateway.js";
import type { Inbox } from "../inbox/service.js";
import type { PushCoordinator } from "../push/coordinator.js";
import { type PluginMachine, type PluginModuleDeps, pluginModule } from "./module.js";

interface Wiring extends Omit<PluginModuleDeps, "changed" | "received" | "eventInbox" | "approval"> {
  gateway: () => Gateway;
  inbox: Inbox | undefined;
  push: PushCoordinator | undefined;
}

export function wirePlugins(machine: PluginMachine, { gateway, inbox, push, ...deps }: Wiring) {
  const { log, db } = deps;
  return pluginModule(machine, {
    ...deps,
    changed: (ids) => runDetached("plugins_changed", gateway().publisher.plugins(ids), (task) => log.error(task, {})),
    received: (events) => gateway().publisher.pluginEvents(events),
    eventInbox: inbox && {
      changed: async (ids, arrivals) => {
        if (arrivals) push?.queuePluginEvents(ids);
        else await push?.pluginEvents(ids);
        await gateway().publisher.inbox(ids);
      },
    },
    approval: inbox && {
      inboxChanged: (ids) => gateway().publisher.inbox(ids),
      announce: async (id, session, at, closed) => {
        await push?.pluginApproval(id, session, at, closed);
      },
      tell: async (id, session, text) => {
        const location = await sessionLocation(db, session);
        if (!location || location.archived_at) return false;
        const { reply, effects } = await gateway().callCli({ kind: "system" }, "session/prompt", { session, input_id: id, parts: [{ type: "text", text }], when_busy: "queue" }, () => true, id);
        await gateway().applyEffects(effects);
        return reply.ok;
      },
    },
  });
}
