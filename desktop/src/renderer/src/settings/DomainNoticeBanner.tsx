// Inline banner for a domain's version mismatch (`client_outdated`, `hub_outdated`), a revoked credential
// (the domain is on its way out and the window returns to pairing), and a certificate mismatch (`wrong_hub`).
// Renders nothing when the domain has no notice.

import { AlertCircle } from "lucide-react";
import type { DomainNotice } from "../data/settings-ops";
import { useDomainNotice } from "../data/settings-web";
import { openJoinDomain } from "../devices/store";
import { useT } from "../i18n";
import type { Translate } from "../shared";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";

function noticeText(t: Translate, notice: DomainNotice): string {
  switch (notice.kind) {
    case "client_outdated":
      return notice.minVersion ? t("conn.clientOutdatedMin", { v: notice.minVersion }) : t("conn.clientOutdated");
    case "hub_outdated":
      return notice.hubVersion ? t("conn.hubOutdatedVer", { v: notice.hubVersion }) : t("conn.hubOutdated");
    case "credential_revoked":
      return t("conn.credentialRevoked");
    case "credential_unreadable":
      return t("conn.credentialUnreadable");
    case "wrong_hub":
      return t("conn.wrongHub");
  }
}

export function DomainNoticeBanner({ hubId, onRetry }: { hubId: string | undefined; onRetry?: () => void }) {
  const t = useT();
  const notice = useDomainNotice(hubId);
  if (!notice) return null;
  // A hub that is behind is worth retrying; a credential this machine cannot open needs pairing again.
  const showRetry = onRetry !== undefined && notice.kind === "hub_outdated";
  return (
    <div role="status" data-domain-notice={notice.kind} className="flex min-h-hit items-center gap-1 rounded-item bg-fill px-2 py-tight text-small text-text2 ring-1 ring-hair">
      <Icon icon={AlertCircle} className="shrink-0 text-wait" />
      <span className="min-w-0 flex-1 text-text">{noticeText(t, notice)}</span>
      {showRetry && (
        <Button tone="secondary" onClick={onRetry}>
          {t("conn.retry")}
        </Button>
      )}
      {notice.kind === "credential_unreadable" && (
        <Button tone="secondary" onClick={() => openJoinDomain()}>
          {t("settings.pairAgain")}
        </Button>
      )}
    </div>
  );
}
