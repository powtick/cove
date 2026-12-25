import type { HubModule } from "@cove/backend/ops";
import { useMemo } from "react";
import { useStore } from "zustand";
import { live } from "../data/live";
import { domainsWith } from "../data/settings-ops";
import { useShownDomains } from "./scope";

/** Whether some joined domain's hub has `module` on (modules.md): with none its entry is not there. The samples have every module. */
export function moduleOn(module: HubModule): boolean {
  return !live || domainsWith(live.store.getState(), module).length > 0;
}

const everyModule = (_module: HubModule) => true;

export const useModuleOn: (module: HubModule) => boolean = live ? hubModule(live) : everyModule;

function hubModule(runtime: NonNullable<typeof live>) {
  return (module: HubModule) => useStore(runtime.store, (hub) => domainsWith(hub, module).length > 0);
}

/** The shown domains whose hub has `module` on: a domain without it has nothing on that module's page. */
export const useDomainsOn: (module: HubModule) => ReturnType<typeof useShownDomains> = live ? hubDomains(live) : (_module) => useShownDomains();

function hubDomains(runtime: NonNullable<typeof live>) {
  return (module: HubModule) => {
    const shown = useShownDomains();
    const on = useStore(runtime.store, (hub) => domainsWith(hub, module).join("\n"));
    return useMemo(() => shown.filter((d) => on.split("\n").includes(d.id)), [shown, on]);
  };
}
