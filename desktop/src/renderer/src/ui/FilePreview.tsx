import { X } from "lucide-react";
import { useT } from "../i18n";
import { IconButton } from "./IconButton";
import { Modal } from "./Modal";

/** Read-only sample files and text from a session's own workspace. */
export function FilePreview({ name, text, onClose }: { name: string; text: string; onClose: () => void }) {
  const t = useT();
  return (
    <Modal open label={name} onClose={onClose} className="w-dialog-browse max-w-full max-h-full">
      <div className="flex items-center gap-1 px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-base font-semibold">{name}</span>
        <IconButton icon={X} label={t("settings.close")} onClick={onClose} />
      </div>
      <pre className="m-0 overflow-auto border-t border-hair p-2 font-mono text-code select-text">{text}</pre>
    </Modal>
  );
}
