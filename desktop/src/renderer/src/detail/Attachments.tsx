import { FileText, ImageIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { loadAttachmentPreview } from "../data/attachments-web";
import { handOff, useFileApps } from "../files/handoff";
import { OpenActions } from "../files/OpenActions";
import { useT } from "../i18n";
import { bridge } from "../platform/electron";
import { useStore } from "../store";
import type { Attachment } from "../transcript";
import { FilePreview } from "../ui/FilePreview";
import { fileSize } from "../ui/file-size";
import { Icon } from "../ui/Icon";
import { ImagePreview } from "../ui/ImagePreview";
import { MiddleText } from "../ui/MiddleText";

/** The session whose page this is: a file in one of its messages opens beside its conversation. */
export const PageSession = createContext<string | null>(null);

/** A message's pictures, as thumbnails (its other files come after its body, `AttachmentRows`). Nothing without one. */
export function Attachments({ items, incoming = false }: { items: Attachment[]; incoming?: boolean }) {
  const pictures = items.filter((a) => a.image);
  if (!pictures.length) return null;
  return (
    <div className={`flex max-w-4/5 flex-wrap gap-1 ${incoming ? "justify-start" : "justify-end"}`}>
      {pictures.map((a, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a delivered message's ordered parts are fixed; the same file can occur twice.
        <AttachmentTile key={i} item={a} previewable />
      ))}
    </div>
  );
}

/** Each attachment once: the same `ref` sent twice is one file; same-named files with their own refs stay apart. */
export function attachmentFiles(items: Attachment[]): Attachment[] {
  const seen = new Set<string>();
  return items.filter((a) => {
    if (a.image) return false;
    if (!a.ref) return true;
    const key = `${a.hubId ?? ""}\0${a.ref}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A message's files after its body (design/files.md §8): one outlined group, a row each with the file's icon, its
 * name, kind and size, then the open actions. The name opens the attachment's file page beside the conversation.
 */
export function AttachmentRows({ items, incoming = false }: { items: Attachment[]; incoming?: boolean }) {
  const files = attachmentFiles(items);
  if (!files.length) return null;
  return (
    <div className={`flex w-full max-w-4/5 flex-col divide-y divide-hair rounded-card border border-hair ${incoming ? "self-start" : "self-end"}`} data-attachment-rows="">
      {files.map((a, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a delivered message's ordered parts are fixed.
        <AttachmentRow key={i} item={a} />
      ))}
    </div>
  );
}

function AttachmentRow({ item }: { item: Attachment }) {
  const t = useT();
  const apps = useFileApps(item.name);
  const session = useContext(PageSession);
  const openReader = useStore((s) => s.openReader);
  const [failed, setFailed] = useState(false);
  const target = useMemo(
    () => ({
      key: `${item.hubId ?? ""}/${item.ref ?? item.name}`,
      name: item.name,
      size: item.size,
      stage: async () => (item.hubId && item.ref ? { hub_id: item.hubId, ref: item.ref, name: item.name, size: item.size } : null),
    }),
    [item.name, item.size, item.hubId, item.ref],
  );
  const pageable = !!session && (!!(item.ref && item.hubId) || item.previewText !== undefined);
  const content = (
    <>
      {apps?.icon ? <img src={apps.icon} alt="" className="size-file-icon shrink-0" draggable={false} /> : <Icon icon={FileText} className="size-file-icon shrink-0 text-text3" />}
      <span className="flex min-w-0 flex-1 flex-col">
        <MiddleText text={item.name} className="text-small font-semibold text-text" />
        {failed ? (
          <span role="alert" className="text-caption text-err">
            {t("errors.attachment")}
          </span>
        ) : (
          <span className="truncate text-caption text-text3">{[apps?.kind, fileSize(item.size)].filter(Boolean).join(" · ")}</span>
        )}
      </span>
    </>
  );
  return (
    <div className="flex items-center gap-1 px-1 py-1" data-attachment={item.name} data-as="file">
      {pageable && session ? (
        <button
          type="button"
          title={item.name}
          onClick={() => openReader({ kind: "attachment", id: session, attachment: item })}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-item px-1 py-tight text-left outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          {content}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1 px-1 py-tight">{content}</span>
      )}
      {item.ref && item.hubId && <OpenActions target={target} download={false} onFailed={(problem) => setFailed(!!problem)} />}
    </div>
  );
}

function ImageTile({ name, url }: { name: string; url: string | undefined }) {
  return (
    <span className="flex size-thumb items-center justify-center overflow-hidden rounded-item bg-fill2 text-text3">
      {url ? <img src={url} alt={name} className="size-full object-cover" /> : <Icon icon={ImageIcon} />}
    </span>
  );
}

function FileTile({ item, subtitle, tooBig, status }: { item: Attachment; subtitle: string; tooBig: boolean; status?: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const content = (
    <>
      {status ?? <Icon icon={FileText} className="text-text3" />}
      <span className="flex min-w-0 flex-1 flex-col">
        <MiddleText text={item.name} className="text-small text-text" />
        {failed ? (
          <span role="status" className="text-caption text-text2">
            {t("errors.attachment")}
          </span>
        ) : (
          subtitle && <span className={`text-caption ${tooBig ? "text-err" : "text-text3"}`}>{subtitle}</span>
        )}
      </span>
    </>
  );
  if ((item.ref && item.hubId) || item.previewText !== undefined) {
    const { hubId, ref, name } = item;
    return (
      <>
        <button
          type="button"
          aria-label={t("attach.openPreview", { name })}
          title={t("attach.openPreview", { name })}
          onClick={() => {
            if (item.previewText !== undefined) setOpen(true);
            else if (hubId && ref)
              runDetached(
                "attachment.preview",
                handOff(bridge()?.os === "darwin" ? "look" : "save", { key: `${hubId}/${ref}`, name, size: item.size, stage: async () => ({ hub_id: hubId, ref, name, size: item.size }) }).then(
                  (ok) => setFailed(!ok),
                  () => setFailed(true),
                ),
              );
          }}
          className={`flex h-thumb w-file items-center gap-1 rounded-item bg-fill2 px-1 text-left outline-none hover:bg-sel focus-visible:inset-ring focus-visible:inset-ring-ring ${tooBig ? "ring-1 ring-err" : ""}`}
        >
          {content}
        </button>
        {open && item.previewText !== undefined && <FilePreview name={name} text={item.previewText} onClose={() => setOpen(false)} />}
      </>
    );
  }
  return <span className={`flex h-thumb w-file items-center gap-1 rounded-item bg-fill2 px-1 ${tooBig ? "ring-1 ring-err" : ""}`}>{content}</span>;
}

export function AttachmentTile({
  item,
  faded = false,
  tooBig = false,
  asFile = false,
  previewable = false,
  status,
  children,
}: {
  item: Attachment;
  faded?: boolean;
  tooBig?: boolean;
  asFile?: boolean;
  previewable?: boolean;
  status?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const showAsImage = item.image === true && !asFile && !tooBig;
  const [previewFailed, setPreviewFailed] = useState(false);
  const imageUrl = item.url ?? loadedUrl ?? undefined;

  useEffect(() => {
    if (!showAsImage || item.url || !item.ref || !item.hubId) return;
    let alive = true;
    runDetached(
      "attachment.preview",
      loadAttachmentPreview(item.hubId, item.ref).then((url) => {
        if (!alive) return;
        if (url) setLoadedUrl(url);
        else setPreviewFailed(true);
      }),
    );
    return () => {
      alive = false;
    };
  }, [showAsImage, item.url, item.ref, item.hubId]);

  const subtitle = tooBig ? t("attach.tooBig") : item.size > 0 ? fileSize(item.size) : (item.mime ?? "");
  return (
    <span className={`relative flex ${faded ? "opacity-45" : ""}`} title={item.name} data-attachment={item.name} data-as={showAsImage ? "image" : "file"}>
      {showAsImage ? (
        previewable && (imageUrl || item.ref) ? (
          <ImagePreview name={item.name} url={imageUrl} failed={previewFailed} thumbnail={<ImageTile name={item.name} url={imageUrl} />} />
        ) : (
          <ImageTile name={item.name} url={imageUrl} />
        )
      ) : (
        <FileTile item={item} subtitle={subtitle} tooBig={tooBig} status={status} />
      )}
      {showAsImage && status && <span className="absolute inset-0 flex items-center justify-center rounded-item bg-surface/70">{status}</span>}
      {children}
    </span>
  );
}
