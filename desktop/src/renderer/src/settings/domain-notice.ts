// Pure text, action and deduplication helpers shared by DomainNoticeBanner and DevicesPage.

import type { DomainNotice } from "../data/settings-ops";
import type { Translate } from "../shared";

export type DomainNoticeActionKind = "retry" | "update_app" | "pair_again";

/** One-line localized message for a domain notice. */
export function domainNoticeText(t: Translate, notice: DomainNotice): string {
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

/** Which button, if any, a DomainNoticeBanner renders for `notice`. */
export function domainNoticeActionKind(notice: DomainNotice, canUpdate: boolean, hasRetry: boolean): DomainNoticeActionKind | null {
  if (notice.kind === "hub_outdated" && hasRetry) return "retry";
  if (notice.kind === "client_outdated" && canUpdate) return "update_app";
  if (notice.kind === "credential_unreadable") return "pair_again";
  return null;
}

/** FrameHead owns client_outdated on DevicesPage (states.md §2); only non-duplicated notices render a banner below it. */
export function shouldShowDevicesBanner(notice: DomainNotice | null): boolean {
  return notice !== null && notice.kind !== "client_outdated";
}

/** Status text rendered in DevicesPage's FrameHead (including minVersion when known in live mode). */
export function devicesFrameWords(t: Translate, state: string, notice: DomainNotice | null): string {
  if (state === "client_outdated") {
    return notice?.kind === "client_outdated" && notice.minVersion ? t("conn.clientOutdatedMin", { v: notice.minVersion }) : t("conn.clientOutdated");
  }
  return state === "hub_outdated" ? t("conn.hubOutdated") : t("devices.unreachable");
}
