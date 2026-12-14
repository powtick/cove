import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { type ReactNode, useRef, useState } from "react";
import { useT } from "../i18n";
import { Button } from "./Form";

/*
 * Dialogs (states.md §5): something self-contained to finish with full attention sits in the middle of
 * the window on `surface` at the `modal` height with the `dialog` radius; the whole window dims behind
 * it (`scrim`). Esc or a click outside closes it; the focus goes in, and back to what opened it after.
 * It fades in growing from 96 % and fades out quicker (motion “Dialog appearing and closing”, app.css `.dialog-*`).
 */

export const SCRIM = "dialog-scrim fixed inset-0 z-40 bg-scrim";
const POPUP = "dialog-popup fixed inset-0 z-50 m-auto flex flex-col overflow-hidden rounded-dialog bg-surface shadow-modal outline-none";

/** A dialog whose size the caller gives (`w-dialog-browse h-dialog-browse-h`, or the whole window less two steps). */
export function Modal({
  open,
  onClose,
  label,
  className,
  finalFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  className: string;
  /** Where the focus goes once it has closed, when not back to what opened it (the prompt, after a choice). */
  finalFocus?: () => HTMLElement | null | undefined;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={SCRIM} />
        <Dialog.Popup aria-label={label} className={`${POPUP} ${className}`} {...(finalFocus ? { finalFocus: () => finalFocus() ?? true } : {})}>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface Ask {
  /** What will be done, as a question (“Deleted worktree「feat/x”？」), `small` 600. */
  title: string;
  /** What it costs, one sentence, `small` `text2`. */
  body: string;
  /** The action's own name (“Deleted”“Remove”“Revoke Pairing”“Delete anyway”). */
  action: string;
  /** The action does no damage (Update All's “Update”): its button is the neutral primary, not red (states.md §6). */
  safe?: boolean;
  /** A second way through that loses something, red at the lower left (leaving unsaved changes: “Don't Save”, as macOS has it). */
  otherLabel?: string;
}

/**
 * The confirmation for what cannot be undone (states.md §6): a small centered box (`dialog` wide), the
 * question, its cost, then Cancel and the action at the lower right. The focus starts on Cancel, so Enter
 * never does the damage; Esc is Cancel.
 */
export function ConfirmDialog({ ask, onConfirm, onCancel, onOther }: { ask: Ask | null; onConfirm: () => void; onCancel: () => void; onOther?: () => void }) {
  const t = useT();
  // Base UI keeps the dialog and its backdrop through the fade. Keep the text and buttons too.
  const [shown, setShown] = useState(ask);
  if (ask && ask !== shown) setShown(ask);
  const cancel = useRef<HTMLDivElement>(null);
  return (
    <AlertDialog.Root
      open={ask !== null}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={SCRIM} />
        <AlertDialog.Popup initialFocus={() => cancel.current?.querySelector("button") ?? null} className={`${POPUP} h-fit w-dialog max-w-full gap-tight p-2`} data-confirm="">
          {shown && (
            <>
              <AlertDialog.Title className="m-0 text-small font-semibold text-text">{shown.title}</AlertDialog.Title>
              <AlertDialog.Description className="m-0 text-small text-text2">{shown.body}</AlertDialog.Description>
              <div className="flex justify-end gap-1 pt-2">
                {shown.otherLabel && (
                  <span className="mr-auto">
                    <Button tone="danger" onClick={() => onOther?.()}>
                      {shown.otherLabel}
                    </Button>
                  </span>
                )}
                <div ref={cancel} className="contents">
                  <Button onClick={onCancel}>{t("tasks.cancel")}</Button>
                </div>
                <Button tone={shown.safe ? "primary" : "danger"} onClick={onConfirm}>
                  {shown.action}
                </Button>
              </div>
            </>
          )}
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
