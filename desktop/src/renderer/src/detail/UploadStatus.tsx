import { RotateCw } from "lucide-react";
import { useT } from "../i18n";
import { Icon } from "../ui/Icon";
import type { Picked } from "./drafts";

/** Covers the image or replaces the file icon. The retry button extends over the whole tile. */
export function UploadStatus({ item, retry }: { item: Picked; retry: () => void }) {
  const t = useT();
  if (item.upload === undefined) return null;
  if (item.upload === "failed") {
    const label = t("attach.retryUpload", { name: item.name });
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        className="flex shrink-0 text-err outline-none after:absolute after:inset-0 after:rounded-item after:ring-1 after:ring-err focus-visible:after:ring-2 focus-visible:after:ring-ring"
        onClick={retry}
      >
        <Icon icon={RotateCw} />
      </button>
    );
  }
  const value = item.size ? Math.floor((100 * item.upload) / item.size) : 0;
  return (
    <span className="pointer-events-none flex shrink-0" role="progressbar" aria-label={t("attach.uploading")} aria-valuenow={value}>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-icon -rotate-90 fill-none stroke-current text-text" strokeWidth="2">
        <circle cx="12" cy="12" r="10" className="text-hair" />
        <circle cx="12" cy="12" r="10" pathLength="100" strokeDasharray={`${value} 100`} />
      </svg>
    </span>
  );
}
