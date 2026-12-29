import { Clock, Paperclip, X } from "lucide-react";
import type { QueuedItem } from "../data/timeline";
import { useT } from "../i18n";
import { Icon } from "../ui/Icon";
import type { Picked } from "./drafts";

export interface Queued {
  id: number;
  text: string;
  files: Picked[];
}

export function HubQueueList({
  items,
  working,
  steerable,
  canQueueEdit,
  canCancel,
  resume,
  onSteer,
  onWithdraw,
}: {
  items: readonly QueuedItem[];
  working: boolean;
  steerable: boolean;
  canQueueEdit: boolean;
  canCancel: boolean;
  resume: (() => void) | undefined;
  onSteer: (item: QueuedItem) => void;
  onWithdraw: (item: QueuedItem) => void;
}) {
  const t = useT();
  if (items.length === 0) return null;
  const last = items.findLast((item) => "raw" in item && item.raw.native && item.raw.state === "queued");
  return (
    <ul className="m-0 flex flex-col border-b border-hair px-2 py-1">
      {items.map((q, index) => {
        const editable = "raw" in q && q.raw.state === "queued" && (!q.raw.native || q === last);
        const canSendNow = editable && (steerable || canQueueEdit);
        const retry = index === 0 ? resume : undefined;
        return (
          <li key={q.id} data-pending-input={q.id} className="flex h-row items-center gap-1 text-base text-text2">
            <Icon icon={Clock} className="size-icon-sm text-text3" />
            <span className="min-w-0 flex-1 truncate">{q.text}</span>
            {q.fileCount > 0 && (
              <span className="flex shrink-0 items-center gap-px text-caption text-text3">
                <Icon icon={Paperclip} className="size-icon-sm" />
                {q.fileCount}
              </span>
            )}
            {(retry || canSendNow) && (
              <button
                type="button"
                onClick={retry ?? (() => onSteer(q))}
                className="shrink-0 rounded-item px-tight text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
              >
                {t(retry ? "detail.send" : working ? "detail.steer" : "detail.sendNow")}
              </button>
            )}
            {("local" in q ? !q.local.accepted && !q.local.inFlight : editable && canCancel) && (
              <button
                type="button"
                aria-label={t("detail.withdraw")}
                title={t("detail.withdraw")}
                onClick={() => onWithdraw(q)}
                className="flex rounded-item text-text3 outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
              >
                <Icon icon={X} className="size-icon-sm" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function PreviewQueueList({
  native,
  items,
  steerable,
  onSteer,
  onWithdraw,
  resume,
}: {
  resume: ((item: Queued) => void) | undefined;
  native: boolean;
  items: readonly Queued[];
  steerable: boolean;
  onSteer: (q: Queued) => void;
  onWithdraw: (q: Queued) => void;
}) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <ul className="m-0 flex flex-col border-b border-hair px-2 py-1">
      {items.map((q, i) => (
        <li key={q.id} className="flex h-row items-center gap-1 text-base text-text2">
          <Icon icon={Clock} className="size-icon-sm text-text3" />
          <span className="min-w-0 flex-1 truncate">{q.text}</span>
          {q.files.length > 0 && (
            <span className="flex shrink-0 items-center gap-px text-caption text-text3">
              <Icon icon={Paperclip} className="size-icon-sm" />
              {q.files.length}
            </span>
          )}
          {((steerable && i === items.length - 1) || (resume && i === 0)) && (
            <button
              type="button"
              onClick={() => (resume ?? onSteer)(q)}
              className="shrink-0 rounded-item px-tight text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
            >
              {t(resume ? "detail.send" : "detail.steer")}
            </button>
          )}
          {(!native || i === items.length - 1) && (
            <button
              type="button"
              aria-label={t("detail.withdraw")}
              title={t("detail.withdraw")}
              onClick={() => onWithdraw(q)}
              className="flex rounded-item text-text3 outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
            >
              <Icon icon={X} className="size-icon-sm" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
