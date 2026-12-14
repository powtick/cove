import { create } from "zustand";
import { type Ask, ConfirmDialog } from "./Modal";

/** The window's one confirmation (states.md §6). */
type Asking = Ask & { run: () => void; runOther?: () => void };

interface Confirming {
  ask: Asking | null;
  open(ask: Asking): void;
  close(): void;
}

export const useConfirm = create<Confirming>()((set) => ({
  ask: null,
  open: (ask) => set({ ask }),
  close: () => set({ ask: null }),
}));

export function ConfirmHost() {
  const ask = useConfirm((s) => s.ask);
  const close = useConfirm((s) => s.close);
  return (
    <ConfirmDialog
      ask={ask}
      onCancel={close}
      onOther={() => {
        const current = useConfirm.getState().ask;
        close();
        current?.runOther?.();
      }}
      onConfirm={() => {
        const current = useConfirm.getState().ask;
        close();
        current?.run();
      }}
    />
  );
}
