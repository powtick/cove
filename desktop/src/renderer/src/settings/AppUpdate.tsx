import { CircleAlert } from "lucide-react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { usePlatform } from "../platform";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { updateFailureKey, updatePercent, useAppUpdate } from "./update";

/**
 * In-app update control shown below the version in Settings → About and on the pairing
 * “App update required” page. Renders nothing when no update is offered or this build cannot update.
 */
export function AppUpdate({ currentHubId }: { currentHubId?: string | undefined }) {
  const t = useT();
  const platform = usePlatform();
  const state = useAppUpdate();

  switch (state.kind) {
    case "none":
      return null;
    case "available":
      return (
        <div data-app-update="available" className="flex flex-col items-center gap-1">
          <Button tone="primary" onClick={() => runDetached("update.start", platform.update.start(currentHubId))}>
            {t("settings.update.to", { v: state.version })}
          </Button>
        </div>
      );
    case "downloading":
      return (
        <div role="status" data-app-update="downloading" className="flex min-h-button items-center text-small text-text2 tabular-nums">
          {t("settings.update.downloading", { p: updatePercent(state.received, state.total) })}
        </div>
      );
    case "preparing":
      return (
        <div role="status" data-app-update="preparing" className="flex min-h-button items-center text-small text-text2">
          {t("settings.update.preparing")}
        </div>
      );
    case "ready":
      return (
        <div data-app-update="ready" className="flex flex-col items-center gap-1">
          <Button tone="primary" onClick={() => runDetached("update.install", platform.update.install())}>
            {t("settings.update.restart")}
          </Button>
        </div>
      );
    case "failed":
      return (
        <div data-app-update="failed" data-update-reason={state.reason} className="flex flex-col items-center gap-2">
          <div role="alert" className="flex items-center gap-1 text-center text-small text-err select-text">
            <Icon icon={CircleAlert} className="shrink-0" />
            <span className="wrap-anywhere">{t(updateFailureKey(state.reason))}</span>
          </div>
          <Button onClick={() => runDetached("update.start", platform.update.start(currentHubId))}>{t("conn.retry")}</Button>
        </div>
      );
  }
}
