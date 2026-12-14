import { ChevronLeft, CircleAlert, Download, File, Lock, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { LightsSpacer } from "../nav/lights";
import { gitStatus, nameOf, type Session } from "../shared";
import { Button } from "../ui/Form";
import { fileSize } from "../ui/file-size";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { Presence } from "../ui/Presence";
import { Editor } from "./Editor";
import type { FileProblem } from "./panels";
import { closeFile, closePanel, downloadFile, isDirty, leave, type Opened, overwriteFile, reloadFile, saveCopy, saveFile, useFiles } from "./store";
import { GIT_TONE } from "./Tree";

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
 * can only be read (outside the home, over 1 MB), × at the end; × holds a dot while there are unsaved changes
 * (as a macOS document window) and turns back into × under the pointer. A save refused because the file
 * changed elsewhere puts one line under the bar with three ways out. Binaries are not opened as text: an image
 * fits the panel's width, a PDF shows as the system draws it, the rest is a big icon, the name, the size and
 * “Download”.
 */
export function FileView({ session, file, docked, offline }: { session: Session; file: Opened; docked: boolean; offline: boolean }) {
  const t = useT();
  const id = session.id;
  const disk = useFiles((s) => s.disks[session.machine]);
  const mark = useFiles((s) => s.panels[id]?.remote?.marks?.[file.path]);
  const git = disk ? gitStatus(disk, file.path)[file.path] : mark;
  const dirty = isDirty(file);
  const name = nameOf(file.path);
  const error = file.saveError && <FileAlert problem={file.saveError} />;
  return (
    <>
      <header className={`flex h-bar shrink-0 items-center gap-tight px-2 ${docked ? "" : "drag"}`}>
        {!docked && <LightsSpacer />}
        <IconButton icon={ChevronLeft} label={t("files.backToTree")} onClick={() => closeFile(id)} />
        <Icon icon={File} className="shrink-0 text-text3" />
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
        <CloseButton dirty={dirty} onClick={() => leave(id, () => closePanel(id))} />
      </header>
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
      {file.binary ? (
        <div className="contents" inert={offline}>
          <BinaryView id={id} file={file} name={name} />
        </div>
      ) : (
        <Editor key={file.path} id={id} file={file} readOnly={offline || !file.editable} />
      )}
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

function BinaryView({ id, file, name }: { id: string; file: Opened; name: string }) {
  const t = useT();
  const bin = file.binary;
  const blob = bin?.blob;
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  if (!bin) return null;
  const src = bin.src ?? (blob && url);
  const generic = (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 px-3 text-center" data-binary="">
      <Icon icon={File} className="size-hero text-text3" />
      <span className="max-w-full truncate text-small font-semibold text-text">{name}</span>
      <span className="font-mono text-caption text-text2">{fileSize(bin.size)}</span>
      <span className="pt-1">
        <Button onClick={() => downloadFile(id, file.path)}>
          <Icon icon={Download} />
          {t("files.download")}
        </Button>
      </span>
    </div>
  );
  if (src && bin.mime.startsWith("image/"))
    return (
      <div className="min-h-0 flex-1 overflow-auto px-2 pb-2" data-binary="image">
        <img src={src} alt={name} className="block h-auto max-w-full" />
      </div>
    );
  if (src && bin.mime === "application/pdf")
    return (
      // The system's PDF viewer where the window has one; the download page where it has not.
      <object data={src} type="application/pdf" aria-label={name} className="flex min-h-0 flex-1 flex-col" data-binary="pdf">
        {generic}
      </object>
    );
  return generic;
}
