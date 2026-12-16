import { ChevronLeft, FileDiff, Folder, X } from "lucide-react";
import { useT } from "../i18n";
import { LightsSpacer } from "../nav/lights";
import { nameOf, repoOf, type Session } from "../shared";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { PanelEdge, usePanelWidth } from "../ui/PanelEdge";
import { FileAlert, FileView } from "./FileView";
import { closePanel, leave, type Panel, setOnly, useFiles } from "./store";
import { Tree } from "./Tree";

/*
 * The file panel (files.md §2) shares the right panel with plans and agents. Docked when the window fits
 * it beside a default-width (or narrower/folded) sidebar, it sits right of the conversation (`width` dragged
 * between `reader` and `reader-max`, staying at least `reader` while a wider sidebar narrows the conversation;
 * `win` with a `hair` line on its left); on narrower windows it takes the detail area and its bar carries the
 * window's controls and ‹ back to the conversation. Two layers: the tree from the session's folder, and one file.
 *
 * Out of reach (the device offline, the hub unreachable) it stays as it was, faded: nothing new opens and
 * nothing saves; it does not say why (the title bar and the bottom area do).
 */
export function FilePanel({ session, panel, docked, room, offline }: { session: Session; panel: Panel; docked: boolean; room: number; offline: boolean }) {
  const t = useT();
  const width = usePanelWidth(room);
  return (
    <section
      aria-label={t("files.title")}
      data-file-panel=""
      style={docked ? { width } : undefined}
      className={`relative flex min-h-0 min-w-0 flex-col ${docked ? "shrink-0 border-l border-hair bg-win" : "flex-1"}`}
    >
      {docked && <PanelEdge room={room} />}
      <div className={`flex min-h-0 flex-1 flex-col ${offline ? "opacity-unsent" : ""}`}>
        {panel.file ? <FileView session={session} file={panel.file} docked={docked} offline={offline} /> : <TreeLayer session={session} panel={panel} docked={docked} offline={offline} />}
      </div>
    </section>
  );
}

function TreeLayer({ session, panel, docked, offline }: { session: Session; panel: Panel; docked: boolean; offline: boolean }) {
  const t = useT();
  const disk = useFiles((s) => s.disks[session.machine]);
  const git = disk ? repoOf(disk, panel.root) !== null : !!panel.remote?.marks;
  const only = git && panel.only;
  const close = () => leave(session.id, () => closePanel(session.id));
  return (
    <>
      <header className={`flex h-bar shrink-0 items-center gap-1 px-2 ${docked ? "" : "drag"}`}>
        {!docked && <LightsSpacer />}
        {!docked && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={close} />}
        <div className="contents" inert={offline}>
          <div className="flex min-w-0 items-center gap-tight text-small font-semibold text-text">
            <Icon icon={Folder} className="shrink-0 text-text3" />
            <MiddleText text={nameOf(panel.root)} />
          </div>
          <span className="flex-1" />
          {git && <IconButton icon={FileDiff} label={t("files.onlyChanged")} pressed={only} onClick={() => setOnly(session.id, !panel.only)} />}
        </div>
        {docked && <IconButton icon={X} label={t("a11y.close")} onClick={close} />}
      </header>
      {panel.error && !offline && (
        <div className="px-2 pb-1">
          <FileAlert problem={panel.error} />
        </div>
      )}
      <div className="contents" inert={offline}>
        <Tree session={session} panel={panel} disk={disk} only={only} />
      </div>
    </>
  );
}
