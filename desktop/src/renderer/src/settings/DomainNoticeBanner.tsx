// Inline banner for a domain's version mismatch (`client_outdated`, `hub_outdated`), a revoked credential
// (the domain is on its way out and the window returns to pairing), and a certificate mismatch (`wrong_hub`).
// Renders nothing when the domain has no notice.

import { AlertCircle } from "lucide-react";
import type { DomainNotice } from "../data/settings-ops";
import { useDomainNotice } from "../data/settings-web";
import { openJoinDomain } from "../devices/store";
import { useT } from "../i18n";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { domainNoticeActionKind, domainNoticeText } from "./domain-notice";
import { hasAppUpdate, useAppUpdate } from "./update";

export function DomainNoticeView({ notice, onRetry }: { notice: DomainNotice; onRetry?: () => void }) {
  const t = useT();
  const action = domainNoticeActionKind(notice, hasAppUpdate(useAppUpdate()), onRetry !== undefined);
  return (
    <div role="status" data-domain-notice={notice.kind} className="flex min-h-hit items-center gap-1 rounded-item bg-fill px-2 py-tight text-small text-text2 ring-1 ring-hair">
      <Icon icon={AlertCircle} className="shrink-0 text-wait" />
      <span className="min-w-0 flex-1 text-text">{domainNoticeText(t, notice)}</span>
      {action === "retry" && onRetry && (
        <Button tone="secondary" onClick={onRetry}>
          {t("conn.retry")}
        </Button>
      )}
      {action === "update_app" && (
        <Button tone="secondary" onClick={() => useStore.getState().openSettings("about")}>
          {t("conn.updateApp")}
        </Button>
      )}
      {action === "pair_again" && (
        <Button tone="secondary" onClick={() => openJoinDomain()}>
          {t("settings.pairAgain")}
        </Button>
      )}
    </div>
  );
}

export function DomainNoticeBanner({ hubId, onRetry }: { hubId: string | undefined; onRetry?: () => void }) {
  const notice = useDomainNotice(hubId);
  return notice ? <DomainNoticeView notice={notice} {...(onRetry ? { onRetry } : {})} /> : null;
}
