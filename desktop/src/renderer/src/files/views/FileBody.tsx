import { File } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type FileKind, hasSource, linkedResource, nameOf, parentOf } from "../../shared";
import { fileSize } from "../../ui/file-size";
import { Icon } from "../../ui/Icon";
import { Editor } from "../Editor";
import { useFileApps } from "../handoff";
import type { Neighbor } from "../html";
import { relatedFile } from "../links";
import { OpenActions } from "../OpenActions";
import { type Opened, panelOf } from "../panels";
import { handOffFailed, setView, stageFile } from "../store";
import { Diagram } from "./Diagram";
import { HtmlView } from "./HtmlView";
import { ImageView } from "./ImageView";
import { JsonView } from "./JsonView";
import { LanguageMenu } from "./LanguageMenu";
import { MarkdownView } from "./MarkdownView";
import { TableView } from "./TableView";

/** What the page shows now: the rendered view or the source (files.md §7). */
export function modeOf(file: Opened, kind: FileKind): "preview" | "source" {
  if (!hasPreview(file, kind)) return "source";
  return file.mode ?? (file.at ? "source" : "preview");
}

/** A rendered view needs the whole text: a file over the edit limit shows its source only. */
export function hasPreview(file: Opened, kind: FileKind): boolean {
  if (file.binary) return kind.view === "svg";
  return !file.paged && !file.more && hasSource(kind.view);
}

/**
 * The page under the bar (files.md §7): a picture, a PDF, a rendered view or the source with its language, or, for a
 * file without a built-in view, its icon, name, size and the ways to open it elsewhere.
 */
export function FileBody({ id, file, kind, offline, platform }: { id: string; file: Opened; kind: FileKind; offline: boolean; platform?: string | undefined }) {
  const name = nameOf(file.path, platform);
  const mode = modeOf(file, kind);
  const text = useMemo(() => file.text.join("\n"), [file.text]);
  if (file.binary) return <Binary id={id} file={file} kind={kind} name={name} mode={mode} offline={offline} />;
  if (mode === "preview") {
    if (kind.view === "svg") return <SvgPicture text={text} name={name} />;
    if (kind.view === "markdown") return <MarkdownView id={id} file={file} offline={offline} platform={platform} />;
    if (kind.view === "csv" || kind.view === "tsv") return <TableView text={text} separator={kind.view === "csv" ? "," : "\t"} />;
    if (kind.view === "json") return <JsonView text={text} onSource={() => setView(id, { mode: "source" })} />;
    if (kind.view === "html") return <PageView id={id} file={file} text={text} name={name} platform={platform} />;
    if (kind.view === "mermaid")
      return (
        <div className="min-h-0 flex-1 overflow-auto p-2" data-file-view="mermaid">
          <Diagram source={text} title={name} onSource={() => setView(id, { mode: "source" })} />
        </div>
      );
  }
  return <Source id={id} file={file} kind={kind} readOnly={offline || !file.editable} />;
}

/** Always draw SVG as an image, even when its source can be edited. */
function SvgPicture({ text, name }: { text: string; name: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [text]);
  return src ? <ImageView key={src} src={src} name={name} /> : null;
}

/** An HTML file's page: pictures, scripts and styles it names read from the session folder only (`linkedResource`). */
function PageView({ id, file, text, name, platform }: { id: string; file: Opened; text: string; name: string; platform?: string | undefined }) {
  const folder = parentOf(file.path, platform) ?? panelOf(id)?.root ?? "/";
  const neighbor = useCallback<Neighbor>(
    async (url, as) => {
      const path = linkedResource(url, panelOf(id)?.root, folder, platform);
      return path ? relatedFile(id, path, as) : null;
    },
    [id, folder, platform],
  );
  return <HtmlView text={text} name={name} neighbor={neighbor} onSource={() => setView(id, { mode: "source" })} />;
}

function Source({ id, file, kind, readOnly }: { id: string; file: Opened; kind: FileKind; readOnly: boolean }) {
  const language = file.language === undefined ? kind.language : file.language;
  return (
    <>
      <Editor key={file.path} id={id} file={file} readOnly={readOnly} language={language} />
      <LanguageMenu language={language} onPick={(picked) => setView(id, { language: picked })} />
    </>
  );
}

function Binary({ id, file, kind, name, mode, offline }: { id: string; file: Opened; kind: FileKind; name: string; mode: "preview" | "source"; offline: boolean }) {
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
  const none = <NoPreview id={id} file={file} name={name} offline={offline} />;
  if (kind.view === "svg" && mode === "source") return <SvgSource id={id} file={file} />;
  if (src && (kind.view === "image" || kind.view === "svg") && bin.mime.startsWith("image/")) return <ImageView key={src} src={src} name={name} />;
  // The built-in PDF viewer, with its pages, zoom, thumbnails and find; a window without one gets the page without a view.
  if (src && kind.view === "pdf" && bin.mime === "application/pdf" && navigator.pdfViewerEnabled)
    return <iframe src={src} title={name} referrerPolicy="no-referrer" allow="" className="block min-h-0 w-full flex-1 border-0" data-binary="pdf" data-file-view="pdf" />;
  return none;
}

/** An SVG's source: read from the picture the page already has, never run. */
function SvgSource({ id, file }: { id: string; file: Opened }) {
  const [text, setText] = useState<string[] | null>(null);
  const blob = file.binary?.blob;
  const src = file.binary?.src;
  useEffect(() => {
    let alive = true;
    setText(null);
    const read = blob ? blob.text() : Promise.resolve(src ? dataText(src) : "");
    read.then(
      (got) => alive && setText(got.split(/\r?\n/)),
      () => alive && setText([]),
    );
    return () => {
      alive = false;
    };
  }, [blob, src]);
  if (!text) return <div className="min-h-0 flex-1" />;
  const source: Opened = { ...file, text, saved: text, editable: false, head: null, hunks: [], diff: null };
  return <Editor key={`${file.path}#source`} id={id} file={source} readOnly language="xml" />;
}

/** A file without a built-in view: its kind's icon (this Mac's, where it can say), name, kind and size, and the ways to open it elsewhere. */
function NoPreview({ id, file, name, offline }: { id: string; file: Opened; name: string; offline: boolean }) {
  const size = file.binary?.size ?? 0;
  const apps = useFileApps(name);
  const path = file.path;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 px-3 text-center" data-binary="" data-file-view="none">
      {apps?.icon ? <img src={apps.icon} alt="" className="size-hero" draggable={false} /> : <Icon icon={File} className="size-hero text-text3" />}
      <span className="max-w-full truncate text-small font-semibold text-text">{name}</span>
      <span className="text-caption text-text2">{[apps?.kind, fileSize(size)].filter(Boolean).join(" · ")}</span>
      <span className="flex items-center gap-1 pt-1" inert={offline}>
        <OpenActions target={{ key: `${id}:${path}`, name, size, stage: () => stageFile(id, path) }} download={false} onFailed={(failed) => handOffFailed(id, path, failed)} />
      </span>
    </div>
  );
}

/** The text of a `data:` URL (the samples' pictures); "" for anything else. */
function dataText(src: string): string {
  const match = /^data:[^,]*?(;base64)?,(.*)$/s.exec(src);
  if (!match) return "";
  const body = match[2] ?? "";
  if (!match[1]) return decodeURIComponent(body);
  return new TextDecoder().decode(Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0)));
}
