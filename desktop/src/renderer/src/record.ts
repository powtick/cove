import type { ActionRecord, Store } from "./state";

/** Every request the app would send to the hub goes into the log (the dev panel and the checks read it). */
export const recorder = (set: (change: (s: Store) => Partial<Store>) => void) => (r: ActionRecord) => set((s) => ({ log: [...s.log, r] }));
