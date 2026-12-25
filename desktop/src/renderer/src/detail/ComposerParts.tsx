import { ArrowUp, FileText, ImageIcon, Plus, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { ContextMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { AttachmentTile } from "./Attachments";
import type { Picked } from "./drafts";
import { UploadStatus } from "./UploadStatus";

/* The parts of the text box both composers share (ComposerBox.tsx): the files over the text, the row under it, send. */

/** Click a thumbnail to preview it. Right-click for its send format and removal. */
export function AttachedRow({
  files,
  faded,
  allowFiles,
  allAsFiles,
  onToggleAsFile,
  retryFile,
  onRemove,
}: {
  files: Picked[];
  allowFiles: boolean;
  faded: boolean;
  retryFile: (f: Picked) => void;
  allAsFiles: boolean;
  onToggleAsFile: (f: Picked) => void;
  onRemove: (f: Picked) => void;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2 px-2 pt-2">
      {files.map((f, i) => (
        <ContextMenu
          key={`${f.name}-${f.size}-${f.url ?? i}`}
          className="flex"
          canOpen={() => true}
          menu={
            <>
              {allowFiles && !allAsFiles && f.image && !f.tooBig && (
                <>
                  <MenuItem icon={f.asFile ? ImageIcon : FileText} onClick={() => onToggleAsFile(f)}>
                    {t(f.asFile ? "attach.asImage" : "attach.asFile")}
                  </MenuItem>
                  <MenuSeparator />
                </>
              )}
              <MenuItem icon={Trash2} danger onClick={() => onRemove(f)}>
                {t("attach.removeItem")}
              </MenuItem>
            </>
          }
        >
          <AttachmentTile
            item={f}
            tooBig={f.tooBig === true}
            faded={faded}
            asFile={allAsFiles || f.asFile === true}
            previewable={!f.tooBig && f.upload === undefined}
            status={f.upload === undefined ? null : <UploadStatus item={f} retry={() => retryFile(f)} />}
          >
            <button
              type="button"
              aria-label={t("attach.remove", { name: f.name })}
              title={t("attach.remove", { name: f.name })}
              onClick={() => onRemove(f)}
              className="absolute -top-1 -right-1 flex size-mark items-center justify-center rounded-pill bg-surface text-text2 shadow-xs ring-1 ring-hair outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-icon-sm" strokeWidth={2} aria-hidden="true" />
            </button>
          </AttachmentTile>
        </ContextMenu>
      ))}
    </div>
  );
}

/**
 * The row under the text: ＋ and the caller's options at the left (the permission mode), its options at the right
 * (agent, model), then send. In the strip (nothing can be sent), only Retry beside the sentence.
 */
export function BottomRow({
  imagesOnly,
  canAttach,
  strip,
  left,
  right,
  onAdd,
  children,
}: {
  imagesOnly: boolean;
  canAttach: boolean;
  strip: boolean;
  left: ReactNode;
  right: ReactNode;
  onAdd: (list: FileList | null) => void;
  children: ReactNode;
}) {
  const t = useT();
  if (strip) return <div className="flex shrink-0 items-center">{children}</div>;
  return (
    <div className="composer-actions flex min-h-send flex-wrap items-center gap-tight">
      {canAttach && (
        <label
          title={t("detail.attach")}
          className="composer-corner flex size-hit items-center justify-center text-text2 hover:bg-fill hover:text-text has-focus-visible:inset-ring has-focus-visible:inset-ring-ring"
        >
          <input
            type="file"
            accept={imagesOnly ? "image/*" : undefined}
            multiple
            aria-label={t("detail.attach")}
            className="sr-only"
            onChange={(e) => {
              onAdd(e.currentTarget.files);
              e.currentTarget.value = "";
            }}
          />
          <Icon icon={Plus} />
        </label>
      )}
      {left}
      {/* Too narrow (or large text): the right group moves to the next line whole, still at the right (components §7). */}
      <span className="ml-auto flex max-w-full min-w-0 items-center gap-tight">
        {right}
        {children}
      </span>
    </div>
  );
}

export function SendButton({ ready, onSend }: { ready: boolean; onSend: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={t("detail.send")}
      title={t("detail.send")}
      disabled={!ready}
      onClick={onSend}
      className="flex size-send shrink-0 items-center justify-center rounded-pill bg-text text-win outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-fill2 disabled:text-text3"
    >
      <Icon icon={ArrowUp} />
    </button>
  );
}
