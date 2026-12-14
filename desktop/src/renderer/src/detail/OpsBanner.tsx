import { AlertCircle, RefreshCw, X } from "lucide-react";
import { runDetached } from "../../../shared/detached";
import { checkUnknownOnHub } from "../data/actions";
import { operationError } from "../data/messages";
import { useOpsState } from "../data/ops-state";
import { useT } from "../i18n";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";

/**
 * Inline status line inside a page's bottom area for `result_unknown` (never auto-replayed; offers
 * a manual `_cove/request/get` check) or a failed write action.
 */
export function OpsBanner({ opKey }: { opKey: string }) {
  const t = useT();
  const unknown = useOpsState((s) => s.unknowns[opKey]);
  const error = useOpsState((s) => s.errors[opKey]);
  const clearUnknown = useOpsState((s) => s.clearUnknown);
  const clearError = useOpsState((s) => s.clearError);

  return (
    <Presence className="error-in [--error-gap:var(--spacing)]">
      {unknown ? (
        <div role="status" data-ops-unknown={opKey} className="flex min-h-hit items-center gap-1 rounded-composer bg-surface py-tight pr-tight pl-2 text-base text-text2 shadow-dock">
          <Icon icon={AlertCircle} className="shrink-0 text-err" />
          <span className="min-w-0 flex-1 wrap-anywhere text-text">
            {t("detail.resultUnknown")}
            {unknown.note ? ` · ${operationError(t, unknown.note)}` : ""}
          </span>
          <Button disabled={unknown.checking} onClick={() => runDetached("ops.check_unknown", checkUnknownOnHub(opKey))}>
            <span className="flex items-center gap-tight">
              <Icon icon={RefreshCw} className="size-icon-sm" />
              {t(unknown.checking ? "detail.checkingResult" : "detail.checkResult")}
            </span>
          </Button>
          <button
            type="button"
            aria-label={t("detail.dismiss")}
            title={t("detail.dismiss")}
            onClick={() => clearUnknown(opKey)}
            className="flex size-hit shrink-0 items-center justify-center rounded-pill text-text3 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
          >
            <Icon icon={X} className="size-icon-sm" />
          </button>
        </div>
      ) : (
        error && (
          <div role="alert" data-ops-error={opKey} className="flex min-h-hit items-center gap-1 rounded-composer bg-surface py-tight pr-tight pl-2 text-base text-text shadow-dock">
            <Icon icon={AlertCircle} className="shrink-0 text-err" />
            <span className="min-w-0 flex-1 wrap-anywhere">{operationError(t, error)}</span>
            <button
              type="button"
              aria-label={t("detail.dismiss")}
              title={t("detail.dismiss")}
              onClick={() => clearError(opKey)}
              className="flex size-hit shrink-0 items-center justify-center rounded-pill text-text3 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
            >
              <Icon icon={X} className="size-icon-sm" />
            </button>
          </div>
        )
      )}
    </Presence>
  );
}
