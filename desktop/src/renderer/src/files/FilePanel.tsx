import { ChevronLeft, FileDiff, Folder, X } from "lucide-react";
import { useT } from "../i18n";
import { nameOf, repoOf, type Session } from "../shared";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { setEnlarged } from "./enlarge";
import { FileAlert, FileView } from "./FileView";
import { type FileTarget, useFileTarget } from "./home";
import { EnlargeButton, PanelBar, PanelFrame, ReadProgress } from "./PanelFrame";
import { closeFolder, closePanel, leave, type Panel, setOnly, treeRoot, useFiles } from "./store";
import { Tree } from "./Tree";

/*
 * The file panel (files.md §2) shares the right panel with plans and agents. Docked when the window fits
 * it beside a default-width (or narrower/folded) sidebar, it sits right of the conversation (`width` dragged
 * between `reader-min` and `reader-max` while the conversation keeps `content-drag-min`; `win` with a `hair`
 * line on its left), and “Enlarge Preview” lays it over the whole window until restored (or Esc); on
 * narrower windows it takes the detail area. Over the details area or the whole window its bar carries the
 * window's controls (and, over the details area, ‹ back to the conversation). Two layers: the tree from the
 * session's folder, or from a folder outside it that a link opened (‹ back to the session's), and one file.
 *
 * Out of reach (the device offline, the hub unreachable) it stays as it was, faded: nothing new opens and
 * nothing saves; it does not say why (the title bar and the bottom area do).
 */
export function FilePanel({
  session,
  panel,
  docked,
  enlarged = false,
  room,
  offline: sessionOffline,
}: {
  session: Session;
  panel: Panel;
  docked: boolean;
  enlarged?: boolean;
  room: number;
  offline: boolean;
}) {
  const t = useT();
  const files = useFileTarget(session);
  const offline = files.target.id === session.id ? sessionOffline : files.offline;
  const layer = { session: files.target, docked, enlarged, offline };
  return (
    <PanelFrame label={t("files.title")} kind="files" docked={docked} enlarged={enlarged} room={room}>
      <div className={`flex min-h-0 flex-1 flex-col ${offline ? "opacity-unsent" : ""}`}>{panel.file ? <FileView {...layer} file={panel.file} /> : <TreeLayer {...layer} panel={panel} />}</div>
    </PanelFrame>
  );
}

function TreeLayer({ session, panel, docked, enlarged, offline }: { session: FileTarget; panel: Panel; docked: boolean; enlarged: boolean; offline: boolean }) {
  const t = useT();
  const disk = useFiles((s) => s.disks[session.machine]);
  const linked = panel.folder !== null;
  // `fs/git_status` only knows the session's repository.
  const git = !linked && (disk ? repoOf(disk, panel.root) !== null : !!panel.remote?.marks);
  const only = git && panel.only;
  const close = () => leave(session.id, () => closePanel(session.id));
  return (
    <>
      <PanelBar docked={docked} enlarged={enlarged} loose>
        {linked ? (
          <IconButton icon={ChevronLeft} label={t("files.backToTree")} onClick={() => closeFolder(session.id)} />
        ) : (
          !docked && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={close} />
        )}
        <div className="contents" inert={offline}>
          <div className="flex min-w-0 items-center gap-tight text-small font-semibold text-text">
            <Icon icon={Folder} className="shrink-0 text-text3" />
            <MiddleText text={(!linked && session.titleOfRoot) || nameOf(treeRoot(panel), panel.platform ?? disk?.platform)} />
          </div>
          <span className="flex-1" />
          <ReadProgress percent={panel.reading} />
          {git && <IconButton icon={FileDiff} label={t("files.onlyChanged")} pressed={only} onClick={() => setOnly(session.id, !panel.only)} />}
        </div>
        {docked && <EnlargeButton enlarged={enlarged} onClick={() => setEnlarged(session.id, !enlarged)} />}
        {(docked || linked) && <IconButton icon={X} label={t("a11y.close")} onClick={close} />}
      </PanelBar>
      {panel.error && !offline && (
        <div className="px-2 pb-1">
          <FileAlert problem={panel.error} />
        </div>
      )}
      <div className="contents" inert={offline}>
        <Tree key={treeRoot(panel)} session={session} panel={panel} disk={disk} only={only} />
      </div>
    </>
  );
}
