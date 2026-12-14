import { create } from "zustand";

/**
 * What is open in conversations: a finished turn's “Worked for …” fold (`session/turn`), a tool line
 * (`session/turn/step`) and its “Expand all” (`…/all`). Kept here rather than in the rows, so it
 * survives scrolling away and visiting another session (components §6 tool row details).
 */
interface Opened {
  open: Record<string, true>;
  toggle(key: string): void;
}

export const useOpened = create<Opened>()((set) => ({
  open: {},
  toggle: (key) =>
    set((s) => {
      const open = { ...s.open };
      if (open[key]) delete open[key];
      else open[key] = true;
      return { open };
    }),
}));
