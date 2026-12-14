import { FileText, ImageIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { loadAttachmentPreview, previewFile } from "../data/attachments-web";
import { useT } from "../i18n";
import type { Attachment } from "../transcript";
import { FilePreview } from "../ui/FilePreview";
import { fileSize } from "../ui/file-size";
import { Icon } from "../ui/Icon";
import { ImagePreview } from "../ui/ImagePreview";
import { MiddleText } from "../ui/MiddleText";

/** Attachments in a message: images as thumbnails, other files as a block with name and size. */
export function Attachments({ items, incoming = false }: { items: Attachment[]; incoming?: boolean }) {
  return (
    <div className={`flex max-w-4/5 flex-wrap gap-1 ${incoming ? "justify-start" : "justify-end"}`}>
      {items.map((a, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a delivered message's ordered parts are fixed; the same file can occur twice.
        <AttachmentTile key={i} item={a} previewable />
      ))}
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
                previewFile(hubId, ref, name).then(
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
