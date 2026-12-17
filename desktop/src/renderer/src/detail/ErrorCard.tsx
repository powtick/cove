import { Check, ChevronRight, CircleAlert, Copy } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n";
import { errorSentence, type Session, type Translate } from "../shared";
import type { SessionError } from "../transcript";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { useCopied } from "../ui/useCopied";

/** Codes after which the agent's process is gone: what brings it back is resuming the session, not a retry. */
const RESUMES = new Set(["agent_exited"]);
const RAW_CODE_RE = /^[A-Za-z0-9_.:-]+$/;

/** Picks the user-facing headline for a turn or session error without ever leaking raw error codes outside Details. */
export function turnErrorHeadline(t: Translate, session: Pick<Session, "agent">, error: SessionError): string {
  if (error.code === "agent_exited") return errorSentence(t, error.code, "errors.cannotContinue", { agent: t(`agent.${session.agent}`) });
  const firstLine = error.detail[0]?.split("\n", 1)[0]?.trim() ?? "";
  if (firstLine && firstLine !== error.code && !RAW_CODE_RE.test(firstLine)) {
    return t("errors.turnFailedReason", { reason: firstLine });
  }
  return t("errors.turnFailed");
}

/**
 * The agent or the session failed (states.md §1): one card inside the failed turn in timeline order (or
 * at the end of the conversation as a fallback when no loaded turn shows it), `raised` on `surface` with
 * the `card` radius. A red icon and one sentence in `chat`, then “Details ›”, which opens the code and the
 * agent's own words in a selectable mono block with a copy button. Only the last thing in the conversation,
 * and only when it can be tried again, offers Retry (Resume session when the agent quit).
 */
export function ErrorCard({ session, error, message, onRetry }: { session: Session; error: SessionError; message?: string; onRetry?: (() => void) | undefined }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [copied, copy] = useCopied("copy_error");
  const details = [...(error.code ? [error.code] : []), ...error.detail].join("\n");
  const hasDetails = details !== "";
  return (
    <div data-error-card="" className="flex flex-col gap-tight rounded-card bg-surface px-2 py-1 shadow-raised select-text">
      <div className="flex items-start gap-1">
        <span className="chat-line flex items-center text-err">
          <Icon icon={CircleAlert} />
        </span>
        <p className="m-0 min-w-0 flex-1 text-chat text-text">{message ?? turnErrorHeadline(t, session, error)}</p>
      </div>
      {(hasDetails || onRetry) && (
        <div className="flex items-center gap-1 pl-3">
          {hasDetails && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="flex h-row items-center gap-tight rounded-item text-small text-text2 outline-none select-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
            >
              {t("errors.details")}
              <Icon icon={ChevronRight} className={`size-icon-sm ${open ? "rotate-90" : ""}`} />
            </button>
          )}
          <span className="flex-1" />
          {onRetry && <Button onClick={onRetry}>{t(RESUMES.has(error.code) ? "detail.resumeSession" : "conn.retry")}</Button>}
        </div>
      )}
      {open && hasDetails && (
        <div className="step-detail">
          <div className="relative mb-1 ml-3 rounded-item bg-fill" data-error-detail="">
            <pre className="m-0 overflow-x-auto py-1 pr-4 pl-1 font-mono text-code whitespace-pre-wrap text-text2 select-text">{details}</pre>
            <span className="absolute top-tight right-tight [&>button]:rounded-index">
              <IconButton icon={copied ? Check : Copy} label={t("history.copy")} small onClick={() => copy(details)} />
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
