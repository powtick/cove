import { useStore } from "../store";

/**
 * The domains the pages list, in the order they were joined. Every page that shows domains reads them here. It only
 * decides what a list shows: dots, counts and notifications go on over every domain. While it is every domain, it is
 * the store's own array, never a new one, so nothing renders again for it.
 */
export const useShownDomains = () => useStore((s) => s.snap.domains);
