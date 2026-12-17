import { ChevronLeft, CodeXml, File, RotateCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Attachment } from "../conversation";
import { useT } from "../i18n";
import { type FileLinks, LinksContext } from "../md/FileLink";
import { Markdown } from "../md/Markdown";
import { LightsSpacer } from "../nav/lights";
import { bridge } from "../platform/electron";
import { type FileKind, fileKind, type Language } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { fileSize } from "../ui/file-size";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { PanelEdge, usePanelWidth } from "../ui/PanelEdge";
import { Editor } from "./Editor";
import { type HandOffTarget, useFileApps } from "./handoff";
import { OpenActions } from "./OpenActions";
import type { Opened } from "./panels";
import { Diagram } from "./views/Diagram";
import { HtmlView } from "./views/HtmlView";
import { ImageView } from "./views/ImageView";
import { JsonView } from "./views/JsonView";
import { LanguageMenu } from "./views/LanguageMenu";
import { TableView } from "./views/TableView";

/*
 * An attachment's file page (design/files.md §8): the copy sent with the message, read-only, from the domain's hub,
 * in the same place and with the same views as a file of the session. It has no folder, so nothing beside it is read:
 * relative links and pictures stay as they are written.
 */

/** What is read before a text view is given up for the open actions. */
const TEXT_MAX = 5 * 1024 * 1024;

type Loaded = { text: string } | { blob: Blob; mime: string } | { failed: true } | { none: true };

/** Text when the bytes are UTF-8 without NUL; otherwise the bytes for a picture, a PDF or the open actions. */
function readBytes(bytes: Uint8Array, mime: string): Loaded {
  if (bytes.byteLength <= TEXT_MAX && !bytes.subarray(0, 8192).includes(0)) {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n/g, "\n") };
    } catch {
      // Not text: the bytes are the file.
    }
  }
  return { blob: new Blob([new Uint8Array(bytes)], { type: mime }), mime };
}

function useAttachment(file: Attachment, attempt: number): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: “Retry” (`attempt`) reads it again.
  useEffect(() => {
    if (file.previewText !== undefined) return setLoaded({ text: file.previewText });
    const hub = bridge()?.hub;
    if (!hub || !file.ref || !file.hubId) return setLoaded({ none: true });
    let alive = true;
    setLoaded(null);
    hub.downloadFile({ hub_id: file.hubId, ref: file.ref }).then(
      (got) => alive && setLoaded(got.ok ? readBytes(got.value.bytes, file.mime ?? got.value.mime) : { failed: true }),
      () => alive && setLoaded({ failed: true }),
    );
    return () => {
      alive = false;
    };
  }, [file.previewText, file.ref, file.hubId, file.mime, attempt]);
  return loaded;
}

/** Links in an attachment: a heading scrolls inside it; anything relative has no folder to open from. */
const NO_FOLDER: FileLinks = {
  available: true,
  open: async (link) => {
    if (!link.startsWith("#")) return false;
    document.querySelector(`[data-attachment-page] [data-slug="${CSS.escape(link.slice(1).toLowerCase())}"]`)?.scrollIntoView({ block: "start" });
    return true;
  },
  picture: async () => null,
};

export function AttachmentPage({ file, docked, room = 0 }: { file: Attachment; docked: boolean; room?: number }) {
  const t = useT();
  const close = useStore((s) => s.closeReader);
  const width = usePanelWidth(room);
  const [attempt, setAttempt] = useState(0);
  const loaded = useAttachment(file, attempt);
  const text = loaded && "text" in loaded ? loaded.text : null;
  const kind = useMemo(() => fileKind(file.name, { first: text?.split("\n", 1)[0], binary: !!loaded && "blob" in loaded }), [file.name, text, loaded]);
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const preview = text !== null && ["markdown", "csv", "tsv", "json", "html", "mermaid"].includes(kind.view);
  const target = useMemo(
    () => ({
      key: `${file.hubId ?? ""}/${file.ref ?? file.name}`,
      name: file.name,
      size: file.size,
      stage: async () => (file.hubId && file.ref ? { hub_id: file.hubId, ref: file.ref, name: file.name, size: file.size } : null),
    }),
    [file.name, file.size, file.hubId, file.ref],
  );
  return (
    <section
      aria-label={file.name}
      style={docked ? { width } : undefined}
      className={`relative flex min-h-0 min-w-0 flex-col ${docked ? "shrink-0 border-l border-hair bg-win" : "flex-1"}`}
      data-attachment-page=""
    >
      {docked && <PanelEdge room={room} />}
      <header className={`flex h-bar shrink-0 items-center gap-tight px-2 ${docked ? "" : "drag"}`}>
        {!docked && <LightsSpacer />}
        {!docked && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={close} />}
        <Icon icon={File} className="shrink-0 text-text3" />
        <span className="flex min-w-0 text-small font-semibold text-text" data-file-name="">
          <MiddleText text={file.name} />
        </span>
        <span className="shrink-0 text-caption text-text3">{t("files.attachment")}</span>
        <span className="flex-1" />
        {preview && <IconButton icon={CodeXml} label={t("files.source")} pressed={mode === "source"} onClick={() => setMode(mode === "source" ? "preview" : "source")} />}
        <OpenActions target={target} />
        {docked && <IconButton icon={X} label={t("a11y.close")} onClick={close} />}
      </header>
      {loaded && "failed" in loaded ? (
        <div role="status" className="flex shrink-0 items-center gap-1 border-b border-hair px-2 pb-1 text-small text-text2">
          <span className="min-w-0 flex-1">{t("errors.attachment")}</span>
          <Button icon={RotateCw} onClick={() => setAttempt(attempt + 1)}>
            {t("files.reload")}
          </Button>
        </div>
      ) : (
        loaded && <AttachmentBody file={file} target={target} loaded={loaded} kind={kind} mode={preview ? mode : "source"} onSource={() => setMode("source")} />
      )}
    </section>
  );
}

function AttachmentBody({ file, target, loaded, kind, mode, onSource }: { file: Attachment; target: HandOffTarget; loaded: Loaded; kind: FileKind; mode: "preview" | "source"; onSource: () => void }) {
  if ("blob" in loaded) return <AttachmentBinary file={file} target={target} blob={loaded.blob} mime={loaded.mime} kind={kind} />;
  if (!("text" in loaded)) return <NoView file={file} target={target} />;
  const text = loaded.text;
  if (mode === "preview") {
    if (kind.view === "markdown")
      return (
        <div className="min-h-0 flex-1 overflow-auto px-3 pt-1 pb-3 select-text" data-file-view="markdown">
          <LinksContext.Provider value={NO_FOLDER}>
            <Markdown text={text} />
          </LinksContext.Provider>
        </div>
      );
    if (kind.view === "csv" || kind.view === "tsv") return <TableView text={text} separator={kind.view === "csv" ? "," : "\t"} />;
    if (kind.view === "json") return <JsonView text={text} onSource={onSource} />;
    if (kind.view === "html") return <HtmlView text={text} name={file.name} neighbor={async () => null} />;
    if (kind.view === "mermaid")
      return (
        <div className="min-h-0 flex-1 overflow-auto p-2" data-file-view="mermaid">
          <Diagram source={text} title={file.name} onSource={onSource} />
        </div>
      );
  }
  return <AttachmentSource name={file.name} text={text} kind={kind} />;
}

/** The text, read-only, colored by its language (the menu under it picks another while the page is open). */
function AttachmentSource({ name, text, kind }: { name: string; text: string; kind: FileKind }) {
  const [language, setLanguage] = useState<Language | null>(kind.language);
  const opened = useMemo<Opened>(() => {
    const lines = text.split("\n");
    return { path: name, text: lines, saved: lines, version: "", head: null, editable: false, conflict: null, diff: null };
  }, [name, text]);
  return (
    <>
      <Editor key={name} id={`attachment:${name}`} file={opened} readOnly language={language} />
      <LanguageMenu language={language} onPick={setLanguage} />
    </>
  );
}

function AttachmentBinary({ file, target, blob, mime, kind }: { file: Attachment; target: HandOffTarget; blob: Blob; mime: string; kind: FileKind }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  if (url && (kind.view === "image" || kind.view === "svg") && mime.startsWith("image/")) return <ImageView key={url} src={url} name={file.name} />;
  if (url && kind.view === "pdf" && mime === "application/pdf" && navigator.pdfViewerEnabled)
    return <iframe src={url} title={file.name} referrerPolicy="no-referrer" allow="" className="block min-h-0 w-full flex-1 border-0" data-file-view="pdf" />;
  return <NoView file={file} target={target} />;
}

/** No built-in view: the kind's icon, name, kind and size, and the open actions. */
function NoView({ file, target }: { file: Attachment; target: HandOffTarget }) {
  const apps = useFileApps(file.name);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 px-3 text-center" data-file-view="none">
      {apps?.icon ? <img src={apps.icon} alt="" className="size-hero" draggable={false} /> : <Icon icon={File} className="size-hero text-text3" />}
      <span className="max-w-full truncate text-small font-semibold text-text">{file.name}</span>
      <span className="text-caption text-text2">{[apps?.kind, fileSize(file.size)].filter(Boolean).join(" · ")}</span>
      <span className="flex items-center gap-1 pt-1">
        <OpenActions target={target} download={false} />
      </span>
    </div>
  );
}
