import { useStore } from "../store";

/** The domains the pages list, in the order they were joined. Every page that shows domains reads them here. */
export const useShownDomains = () => useStore((s) => s.snap.domains);
