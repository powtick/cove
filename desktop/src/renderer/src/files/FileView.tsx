import { ChevronLeft, CircleAlert, CodeXml, File, Lock, X } from "lucide-react";
import { useMemo } from "react";
import { useT } from "../i18n";
import { fileKind, gitStatus, nameOf, samePathFor } from "../shared";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { Presence } from "../ui/Presence";
import { setEnlarged } from "./enlarge";
import type { FileTarget } from "./home";
import { OpenActions } from "./OpenActions";
import { Decoration, EnlargeButton, PanelBar, ReadProgress } from "./PanelFrame";
import type { FileProblem } from "./panels";
import { closeFile, closePanel, handOffFailed, isDirty, leave, type Opened, overwriteFile, reloadFile, saveCopy, saveFile, setView, stageFile, useFiles } from "./store";
import { GIT_TONE } from "./Tree";
import { FileBody, hasPreview, modeOf } from "./views/FileBody";

export function FileAlert({ problem }: { problem: FileProblem }) {
  const t = useT();
  return (
    <span role="alert" className="flex min-w-0 items-center gap-tight select-text text-small text-text">
      <Icon icon={CircleAlert} className="size-icon-sm shrink-0 text-err" />
      {t(problem)}
    </span>
  );
}

/*
 * One file (files.md §2, second level): ‹ back to the tree, its name (middle-truncated) and git's letter, a lock when it
 * can only be read (outside the home, over the edit limit), docked “Enlarge Preview” (files.md §1), × at the end; × holds a dot
 * while there are unsaved changes (as a macOS document window) and turns back into × under the pointer. A save refused
 * because the file changed elsewhere puts one line under the bar with three ways out. A file with a rendered view
 * (Markdown, a table, JSON, an SVG) has “Source” in the bar to switch to its text and back (files.md §7), and every file
 * has the open actions: Quick Look, Open in another app, Download (files.md §8).
 */
function markOf<T>(marks: Record<string, T> | null | undefined, path: string, platform: string | undefined): T | undefined {
  if (!marks) return undefined;
  return marks[path] ?? Object.entries(marks).find(([candidate]) => samePathFor(platform, candidate, path))?.[1];
}

export function FileView({ session, file, docked, enlarged, offline }: { session: FileTarget; file: Opened; docked: boolean; enlarged: boolean; offline: boolean }) {
  const t = useT();
  const id = session.id;
  const disk = useFiles((s) => s.disks[session.machine]);
  const reading = useFiles((s) => s.panels[id]?.reading);
  const panel = useFiles((s) => s.panels[id]);
  const platform = panel?.platform ?? disk?.platform;
  const git = markOf(disk ? gitStatus(disk, file.path) : panel?.remote?.marks, file.path, platform);
  const dirty = isDirty(file);
  const name = nameOf(file.path, platform);
  const first = file.text[0];
  const kind = useMemo(() => fileKind(file.path, { first, binary: !!file.binary, platform }), [file.path, first, file.binary, platform]);
  const path = file.path;
  const size = useMemo(() => file.binary?.size ?? new TextEncoder().encode(file.saved.join("\n")).length, [file.binary, file.saved]);
  const target = useMemo(() => ({ key: `${id}:${path}`, name, size, stage: () => stageFile(id, path) }), [name, size, id, path]);
  const mode = modeOf(file, kind);
  const error = file.saveError && <FileAlert problem={file.saveError} />;
  return (
    <>
      <PanelBar docked={docked} enlarged={enlarged}>
        <IconButton icon={ChevronLeft} label={t("files.backToTree")} onClick={() => closeFile(id)} />
        <Decoration>
          <Icon icon={File} className="shrink-0 text-text3" />
        </Decoration>
        <span className={`flex min-w-0 text-small font-semibold ${git ? GIT_TONE[git] : "text-text"}`} data-file-name="">
          <MiddleText text={name} />
        </span>
        {git && <span className={`shrink-0 font-mono text-caption ${GIT_TONE[git]}`}>{git}</span>}
        {!file.editable && !file.binary && (
          <span role="img" aria-label={t("files.readOnly")} className="flex shrink-0 text-text3">
            <Icon icon={Lock} />
          </span>
        )}
        <span className="flex-1" />
        <ReadProgress percent={reading} />
        {hasPreview(file, kind) && <IconButton icon={CodeXml} label={t("files.source")} pressed={mode === "source"} onClick={() => setView(id, { mode: mode === "source" ? "preview" : "source" })} />}
        <span className="contents" inert={offline}>
          <OpenActions target={target} onFailed={(failed) => handOffFailed(id, file.path, failed)} />
        </span>
        {docked && <EnlargeButton enlarged={enlarged} onClick={() => setEnlarged(id, !enlarged)} />}
        <CloseButton dirty={dirty} onClick={() => leave(id, () => closePanel(id))} />
      </PanelBar>
      {file.unknown ? (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-hair px-2 pb-1 text-small text-text2" inert={offline || file.saving}>
          <span className="min-w-0 flex-1">{error}</span>
          <Button onClick={() => saveFile(id)}>{t(file.saving ? "detail.checkingResult" : "detail.checkResult")}</Button>
        </div>
      ) : file.conflict !== null ? (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-hair px-2 pb-1 text-small text-text2" data-conflict="" inert={offline || file.saving}>
          <span className="min-w-0 flex-1">{error ?? t("files.changedElsewhere")}</span>
          <Button onClick={() => reloadFile(id)}>{t("files.reload")}</Button>
          <Button onClick={() => overwriteFile(id)}>{t("files.overwrite")}</Button>
          <Button onClick={() => saveCopy(id)}>{t("files.saveCopy")}</Button>
        </div>
      ) : (
        <Presence className="error-in shrink-0">{error && <div className="border-b border-hair px-2 pb-1">{error}</div>}</Presence>
      )}
      <FileBody id={id} file={file} kind={kind} offline={offline} platform={platform} />
    </>
  );
}

/** × at the end of the bar; with unsaved changes a dot in its place until the pointer is over it. */
function CloseButton({ dirty, onClick }: { dirty: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={dirty ? `${t("a11y.close")}, ${t("files.unsaved")}` : t("a11y.close")}
      title={t("a11y.close")}
      onClick={onClick}
      data-dirty={dirty ? "" : undefined}
      className="group/close no-drag flex size-hit shrink-0 items-center justify-center rounded-item text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
    >
      {dirty && <span className="unsaved-dot group-hover/close:hidden group-focus-visible/close:hidden" aria-hidden="true" />}
      <Icon icon={X} className={dirty ? "hidden group-hover/close:block group-focus-visible/close:block" : ""} />
    </button>
  );
}
