import { useMemo } from "react";
import { shownDomains } from "../shared";
import { useStore } from "../store";

/**
 * The domains the pages list, in the order they were joined: all of them, or the filtered one (modules §1 “Domain
 * filter”). Every page that shows domains reads them here. It only decides what a list shows: dots, counts and
 * notifications go on over every domain. While it is every domain, it is the store's own array, never a new one, so
 * nothing renders again for it.
 */
export function useShownDomains() {
  const domains = useStore((s) => s.snap.domains);
  const scope = useStore((s) => s.scope);
  return useMemo(() => shownDomains(domains, scope), [domains, scope]);
}
