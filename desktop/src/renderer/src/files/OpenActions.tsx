import { ChevronDown, Download, Eye, SquareArrowOutUpRight } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import type { AppChoice, FileApps } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { mayOpen } from "../shared";
import { DropMenu, MenuGroup, MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { cancelHandOff, canQuickLook, type HandOffTarget, handOff, quickLook, type Transfer, useFileApps } from "./handoff";

/*
 * The open actions (design/files.md §8), the same on an attachment row, the file page's bar and the page of a file
 * without a view: Quick Look (the eye), Open (the default app's own icon + “Open”, a divider, ⌄ for every app that
 * takes the file), Download. Every button is transparent with a hair outline. The apps come from this Mac; with none
 * to ask (another system, the samples) there is no Open. A transfer shows its percentage where it was started, and
 * that button or Esc stops it.
 */

const OUTLINE = "no-drag flex h-button shrink-0 items-center rounded-item border border-hair text-small text-text outline-none";
const FOCUS = "outline-none focus-visible:inset-ring focus-visible:inset-ring-ring";

function AppIcon({ app }: { app: AppChoice | null | undefined }) {
  if (app?.icon) return <img src={app.icon} alt="" className="size-icon shrink-0" draggable={false} />;
  return <Icon icon={SquareArrowOutUpRight} className="text-text2" />;
}

export function OpenActions({ target, download = true, onFailed }: { target: HandOffTarget; download?: boolean; onFailed?: (failed: boolean) => void }) {
  const t = useT();
  const apps = useFileApps(target.name);
  const [busy, setBusy] = useState<Transfer | null>(null);
  const run = (kind: Transfer["kind"], app: string | null) => {
    if (busy) return;
    const task = crypto.randomUUID();
    setBusy({ kind, task, received: 0 });
    onFailed?.(false);
    const done = handOff(kind, target, app, task, (received) => setBusy((b) => (b?.task === task ? { ...b, received } : b)))
      .then(
        (ok) => onFailed?.(!ok),
        () => onFailed?.(true),
      )
      .finally(() => setBusy((b) => (b?.task === task ? null : b)));
    runDetached(`files.${kind}`, done);
  };
  const look = () => {
    onFailed?.(false);
    runDetached(
      "files.quickLook",
      quickLook(target).then(
        (ok) => onFailed?.(!ok),
        () => onFailed?.(true),
      ),
    );
  };
  const cancel = () => busy && cancelHandOff(busy.task);
  const stopOnEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !busy) return;
    e.stopPropagation();
    cancel();
  };
  const percent = busy && target.size > 0 ? Math.min(99, Math.floor((busy.received / target.size) * 100)) : 0;
  const progress = (
    <button
      type="button"
      aria-label={t("files.cancelDownload")}
      title={t("files.cancelDownload")}
      onClick={cancel}
      onKeyDown={stopOnEscape}
      className={`${OUTLINE} ${FOCUS} min-w-button justify-center px-1 font-mono text-caption text-text2 hover:bg-fill`}
      data-progress={percent}
    >
      {percent}%
    </button>
  );
  return (
    <span className="flex shrink-0 items-center gap-tight" data-open-actions="">
      {canQuickLook() && (
        <button type="button" aria-label={t("files.quickLook")} title={t("files.quickLook")} onClick={look} className={`${OUTLINE} ${FOCUS} w-button justify-center hover:bg-fill`}>
          <Icon icon={Eye} className="text-text2" />
        </button>
      )}
      {apps && (busy?.kind === "open" ? progress : <OpenButton name={target.name} apps={apps} onOpen={(app) => run("open", app)} />)}
      {download &&
        (busy?.kind === "save" ? (
          progress
        ) : (
          <button type="button" aria-label={t("files.download")} title={t("files.download")} onClick={() => run("save", null)} className={`${OUTLINE} ${FOCUS} w-button justify-center hover:bg-fill`}>
            <Icon icon={Download} className="text-text2" />
          </button>
        ))}
    </span>
  );
}

/**
 * Open: the default app's icon and “Open”, then ⌄ with every app (the default first, marked). Without a default the
 * whole button reads “Open With…” and opens that menu. A program or script is never opened: the button is off.
 */
function OpenButton({ name, apps, onOpen }: { name: string; apps: FileApps; onOpen: (app: string | null) => void }) {
  const t = useT();
  if (!mayOpen(name))
    return (
      <span className={`${OUTLINE} gap-tight px-1 opacity-40`} title={t("files.notOpened")} data-open="off">
        <AppIcon app={apps.default} />
        {t("files.open")}
      </span>
    );
  const menu = (
    <MenuGroup label={t("files.openWith")}>
      {apps.default && (
        <MenuItem icon={<AppIcon app={apps.default} />} end={<span className="shrink-0 pl-2 text-text3">{t("files.defaultApp")}</span>} onClick={() => onOpen(null)}>
          {apps.default.name}
        </MenuItem>
      )}
      {apps.others.map((app) => (
        <MenuItem key={app.path} icon={<AppIcon app={app} />} onClick={() => onOpen(app.path)}>
          {app.name}
        </MenuItem>
      ))}
    </MenuGroup>
  );
  if (!apps.default)
    return (
      <DropMenu label={t("files.openWithMore")} align="end" className={`${OUTLINE} gap-tight px-1 hover:bg-fill`} trigger={<span data-open="choose">{t("files.openWithMore")}</span>} menu={menu} />
    );
  return (
    <span className={OUTLINE} data-open="default">
      <button type="button" title={apps.default.name} onClick={() => onOpen(null)} className={`flex h-full items-center gap-tight rounded-l-item pr-1 pl-1 hover:bg-fill ${FOCUS}`}>
        <AppIcon app={apps.default} />
        {t("files.open")}
      </button>
      <span aria-hidden className="h-3 w-px shrink-0 bg-hair" />
      <DropMenu
        label={t("files.openWith")}
        align="end"
        className="flex h-full items-center rounded-r-item px-tight text-text2 hover:bg-fill"
        trigger={<Icon icon={ChevronDown} className="size-icon-sm" />}
        menu={menu}
      />
    </span>
  );
}
