import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { Icon } from "./Icon";
import { SCRIM } from "./Modal";

/** A thumbnail in a delivered message opens its full image, keyboard and pointer alike. */
export function ImagePreview({ name, url, failed, thumbnail }: { name: string; url: string | undefined; failed: boolean; thumbnail: ReactNode }) {
  const t = useT();
  const trigger = t("attach.openPreview", { name });
  return (
    <Dialog.Root>
      <Dialog.Trigger aria-label={trigger} title={trigger} className="rounded-item outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {thumbnail}
      </Dialog.Trigger>
      <Dialog.Portal>
        {/* The full image fills the window less two steps on each side (states.md §5), over the dimmed window. */}
        <Dialog.Backdrop className={SCRIM} />
        <Dialog.Popup className="dialog-popup fixed inset-2 z-50 flex flex-col overflow-hidden rounded-dialog bg-surface shadow-modal outline-none" data-image-preview="">
          <div className="flex min-h-hit items-center gap-2 px-2 py-tight">
            <Dialog.Title className="m-0 min-w-0 flex-1 truncate text-base text-text">{name}</Dialog.Title>
            <Dialog.Close
              aria-label={t("settings.close")}
              className="flex size-hit items-center justify-center rounded-item text-text2 outline-none hover:bg-fill focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon icon={X} />
            </Dialog.Close>
          </div>
          {url ? (
            <img src={url} alt={name} className="min-h-0 w-full flex-1 object-contain" />
          ) : (
            <p role="status" className="m-0 px-2 pb-2 text-base text-text2">
              {t(failed ? "errors.attachment" : "attach.loadingPreview")}
            </p>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
