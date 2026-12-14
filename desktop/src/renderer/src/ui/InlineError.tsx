import { Check, ChevronRight, CircleAlert, Copy, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { Presence } from "./Presence";
import { useCopied } from "./useCopied";

interface InlineErrorProps {
  message: string;
  detail: string;
  children?: ReactNode;
  onDismiss?: () => void;
  alignEnd?: boolean;
}

/** The action stays beside the reason. Only the disclosure shows the copyable diagnostic. */
export function InlineError({ message, detail, children, onDismiss, alignEnd }: InlineErrorProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [copied, copy] = useCopied("copy_error");
  return (
    <div className={`flex min-w-0 flex-col gap-tight text-caption text-text2 select-text ${alignEnd ? "items-end" : ""}`}>
      <div className={`flex max-w-full items-start ${alignEnd ? "gap-1" : "gap-tight"}`}>
        <span className="caption-line flex shrink-0 items-center text-err">
          <Icon icon={CircleAlert} className="size-icon-sm" />
        </span>
        <div className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-1 ${alignEnd ? "justify-end" : ""}`}>
          <span role="status" className="wrap-anywhere">
            {message}
          </span>
          {children}
          {detail && (
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex shrink-0 items-center rounded-item hover:text-text">
              {t("errors.details")}
              <Icon icon={ChevronRight} className={`size-icon-sm ${open ? "rotate-90" : ""}`} />
            </button>
          )}
        </div>
        {onDismiss && <IconButton icon={X} label={t("menu.close")} small onClick={onDismiss} />}
      </div>
      <Presence className="step-detail max-w-full">
        {open && (
          <div className="flex items-center gap-tight rounded-item bg-fill py-tight pr-tight pl-1 [&>button]:rounded-index" data-error-detail="">
            <code className="min-w-0 flex-1 text-code whitespace-pre-wrap wrap-anywhere">{detail}</code>
            <IconButton icon={copied ? Check : Copy} label={t("history.copy")} small onClick={() => copy(detail)} />
          </div>
        )}
      </Presence>
    </div>
  );
}
