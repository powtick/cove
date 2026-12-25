import { useMemo } from "react";
import { shownDomains } from "../shared";
import { useStore } from "../store";

/** The domains the pages list, in the order they were joined: all of them, or the filtered one (modules §1 “Domain filter”). Every page that shows domains reads them here. */
export function useShownDomains() {
  const domains = useStore((s) => s.snap.domains);
  const scope = useStore((s) => s.scope);
  return useMemo(() => shownDomains(domains, scope), [domains, scope]);
}
