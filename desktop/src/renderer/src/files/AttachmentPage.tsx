import { ChevronLeft, CodeXml, File, RotateCw, X } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { MEMORY_DOWNLOAD_BYTES } from "../../../shared/bridge";
import type { Attachment } from "../conversation";
import { useT } from "../i18n";
import { type FileLinks, LinksContext } from "../md/FileLink";
import { Markdown } from "../md/Markdown";
import { bridge } from "../platform/electron";
import { FILE_LIMITS, type FileKind, fileKind, hasSource, type Language } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { fileSize } from "../ui/file-size";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { Editor } from "./Editor";
import { setAttachmentEnlarged } from "./enlarge";
import { type HandOffTarget, useFileApps } from "./handoff";
import { OpenActions } from "./OpenActions";
import { Decoration, EnlargeButton, PanelBar, PanelFrame } from "./PanelFrame";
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

/**
 * What the page holds: text for the views, bytes for a picture or a PDF, or nothing it can show. `tooLarge`: over what
 * it reads into memory (`MEMORY_DOWNLOAD_BYTES`) or shows as text (`FILE_LIMITS.attachmentTextBytes`): Quick Look,
 * Open and Download stream it instead.
 */
type Loaded = { text: string } | { blob: Blob; mime: string; tooLarge: boolean } | { failed: true } | { none: true } | { tooLarge: true };

/** Keep known binary formats intact. Even a valid PDF can consist entirely of ASCII. */
function readBytes(bytes: Uint8Array, mime: string, name: string): Loaded {
  const textual = !["binary", "image", "pdf"].includes(fileKind(name).view);
  if (textual && bytes.byteLength <= FILE_LIMITS.attachmentTextBytes && !bytes.subarray(0, 8192).includes(0)) {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n/g, "\n") };
    } catch {
      // Not text: the bytes are the file.
    }
  }
  return { blob: new Blob([new Uint8Array(bytes)], { type: mime }), mime, tooLarge: textual && bytes.byteLength > FILE_LIMITS.attachmentTextBytes };
}

function useAttachment(file: Attachment, attempt: number): Loaded | null {
  const [loaded, setLoaded] = useState<{ key: string; loaded: Loaded } | null>(null);
  const key = `${file.hubId ?? ""}/${file.ref ?? file.name}/${attempt}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: “Retry” (`attempt`) reads it again.
  useEffect(() => {
    const done = (got: Loaded) => setLoaded({ key, loaded: got });
    if (file.previewText !== undefined) return done({ text: file.previewText });
    const hub = bridge()?.hub;
    if (!hub || !file.ref || !file.hubId) return done({ none: true });
    // Over what is read into memory: the open actions stream it. A size the message didn't say (0) is tried.
    if (file.size > MEMORY_DOWNLOAD_BYTES) return done({ tooLarge: true });
    let alive = true;
    hub.downloadFile({ hub_id: file.hubId, ref: file.ref }).then(
      (got) => alive && done(got.ok ? readBytes(got.value.bytes, file.mime ?? got.value.mime, file.name) : { failed: true }),
      () => alive && done({ failed: true }),
    );
    return () => {
      alive = false;
    };
  }, [key, file.previewText, file.size, file.mime]);
  // Another attachment (or a retry) never shows the last one's bytes while it loads.
  return loaded?.key === key ? loaded.loaded : null;
}

/** Links in an attachment: a heading scrolls inside it (`page`); anything relative has no folder to open from. */
const linksIn = (page: RefObject<HTMLElement | null>): FileLinks => ({
  available: true,
  open: async (link) => {
    if (!link.startsWith("#")) return "detail.fileUnavailable";
    page.current?.querySelector(`[data-slug="${CSS.escape(link.slice(1).toLowerCase())}"]`)?.scrollIntoView({ block: "start" });
    return null;
  },
  picture: async () => null,
});

/** `session`: the one it was opened in. */
export function AttachmentPage({
  session,
  file,
  docked,
  enlarged = false,
  room = 0,
  onClose,
}: { file: Attachment; enlarged?: boolean; room?: number } & ({ session: string; docked: boolean; onClose?: never } | { session?: never; docked: false; onClose: () => void })) {
  const t = useT();
  const closeReader = useStore((s) => s.closeReader);
  const close =
    onClose ??
    (() => {
      if (session) closeReader(session);
    });
  const [attempt, setAttempt] = useState(0);
  const loaded = useAttachment(file, attempt);
  const text = loaded && "text" in loaded ? loaded.text : null;
  const kind = useMemo(() => fileKind(file.name, { first: text?.split("\n", 1)[0], binary: !!loaded && "blob" in loaded }), [file.name, text, loaded]);
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const preview = text !== null && hasSource(kind.view);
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
    <PanelFrame label={file.name} kind="attachment" docked={docked} enlarged={enlarged} room={room}>
      <PanelBar docked={docked} enlarged={enlarged}>
        {!docked && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={close} />}
        <Decoration>
          <Icon icon={File} className="shrink-0 text-text3" />
        </Decoration>
        <span className="flex min-w-0 text-small font-semibold text-text" data-file-name="">
          <MiddleText text={file.name} />
        </span>
        <Decoration>
          <span className="shrink-0 text-caption text-text3">{t("files.attachment")}</span>
        </Decoration>
        <span className="flex-1" />
        {preview && <IconButton icon={CodeXml} label={t("files.source")} pressed={mode === "source"} onClick={() => setMode(mode === "source" ? "preview" : "source")} />}
        <OpenActions target={target} />
        {docked && <EnlargeButton enlarged={enlarged} onClick={() => setAttachmentEnlarged(session, !enlarged)} />}
        {docked && <IconButton icon={X} label={t("a11y.close")} onClick={close} />}
      </PanelBar>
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
    </PanelFrame>
  );
}

function AttachmentMarkdown({ text }: { text: string }) {
  const page = useRef<HTMLDivElement>(null);
  const [links] = useState(() => linksIn(page));
  return (
    <div ref={page} className="min-h-0 flex-1 overflow-auto px-3 pt-1 pb-3 select-text" data-file-view="markdown">
      <LinksContext.Provider value={links}>
        <Markdown text={text} />
      </LinksContext.Provider>
    </div>
  );
}

function AttachmentBody({ file, target, loaded, kind, mode, onSource }: { file: Attachment; target: HandOffTarget; loaded: Loaded; kind: FileKind; mode: "preview" | "source"; onSource: () => void }) {
  if ("blob" in loaded) return <AttachmentBinary file={file} target={target} blob={loaded.blob} mime={loaded.mime} kind={kind} tooLarge={loaded.tooLarge} />;
  if (!("text" in loaded)) return <NoView file={file} target={target} tooLarge={"tooLarge" in loaded} />;
  const text = loaded.text;
  if (mode === "preview") {
    // An SVG is drawn as a picture: in an <img>, where it runs nothing and loads nothing.
    if (kind.view === "svg") return <ImageView src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} name={file.name} />;
    if (kind.view === "markdown") return <AttachmentMarkdown text={text} />;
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

function AttachmentBinary({ file, target, blob, mime, kind, tooLarge }: { file: Attachment; target: HandOffTarget; blob: Blob; mime: string; kind: FileKind; tooLarge: boolean }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  if (url && (kind.view === "image" || kind.view === "svg") && mime.startsWith("image/")) return <ImageView key={url} src={url} name={file.name} />;
  if (url && kind.view === "pdf" && mime === "application/pdf" && navigator.pdfViewerEnabled)
    return <iframe src={url} title={file.name} referrerPolicy="no-referrer" allow="" className="block min-h-0 w-full flex-1 border-0" data-file-view="pdf" />;
  return <NoView file={file} target={target} tooLarge={tooLarge} />;
}

/** No built-in view, or too big to show here (said so): the kind's icon, name, kind and size, and the open actions. */
function NoView({ file, target, tooLarge }: { file: Attachment; target: HandOffTarget; tooLarge: boolean }) {
  const t = useT();
  const apps = useFileApps(file.name);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 px-3 text-center" data-file-view="none" data-too-large={tooLarge ? "" : undefined}>
      {apps?.icon ? <img src={apps.icon} alt="" className="size-hero" draggable={false} /> : <Icon icon={File} className="size-hero text-text3" />}
      <span className="max-w-full truncate text-small font-semibold text-text">{file.name}</span>
      <span className="text-caption text-text2">{[apps?.kind, file.size > 0 ? fileSize(file.size) : null].filter(Boolean).join(" · ")}</span>
      {tooLarge && (
        <span role="note" className="max-w-full text-small text-text2">
          {t("files.attachmentTooLarge")}
        </span>
      )}
      <span className="flex items-center gap-1 pt-1">
        <OpenActions target={target} />
      </span>
    </div>
  );
}
