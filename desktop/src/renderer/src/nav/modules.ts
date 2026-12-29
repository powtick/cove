import type { HubModule } from "@cove/backend/ops";
import { useMemo } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { live } from "../data/live";
import { domainsWith } from "../data/settings-ops";
import { useShownDomains } from "./scope";

/** `?without=inbox,topics`: the samples as on hubs that have these modules off. Else they have every module. */
const WITHOUT = new URLSearchParams(location.search).get("without")?.split(",") ?? [];

/** Whether some joined domain's hub has `module` on (modules.md): with none its entry is not there. */
export function moduleOn(module: HubModule): boolean {
  return live ? domainsWith(live.store.getState(), module).length > 0 : !WITHOUT.includes(module);
}

/** The domains whose hub has `module` on; null for all of them (the samples). */
export const useModuleDomains: (module: HubModule) => readonly string[] | null = live ? moduleDomains(live) : (module) => (WITHOUT.includes(module) ? NONE : null);
const NONE: readonly string[] = [];

export function useModuleOn(module: HubModule): boolean {
  const domains = useModuleDomains(module);
  return domains === null || domains.length > 0;
}

function moduleDomains(runtime: NonNullable<typeof live>) {
  return (module: HubModule) =>
    useStore(
      runtime.store,
      useShallow((hub) => domainsWith(hub, module)),
    );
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
