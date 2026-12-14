import { ArrowUp, CircleAlert, FileText, ImageIcon, Plus, Trash2, X } from "lucide-react";
import { type ClipboardEvent, createRef, type DragEvent, type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStore as useZustand } from "zustand";
import { createStore } from "zustand/vanilla";
import { runDetached } from "../../../shared/detached";
import { EMPTY_FEED, type FeedState } from "../data/feed";
import { feed } from "../data/live";
import { scoped, unscoped } from "../data/view";
import { useT } from "../i18n";
import { bridge } from "../platform/electron";
import { forModel } from "../shared";
import { useStore } from "../store";
import { commandsOf } from "../transcript";
import { ContextMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { AttachmentTile } from "./Attachments";
import { type Choice, ChoiceList, choicesFor, type MentionSearch, useMentions } from "./ChoiceList";
import { CommandMenus } from "./Choices";
import { stageFiles } from "./draft-uploads";
import { attached, draftSelections, drafts, MAX_FILES, type Picked, selectOnMount, setAttachments, watchAttachments } from "./drafts";
import { UploadStatus } from "./UploadStatus";
import { useStripHeight } from "./useStripHeight";

const NO_FEED = createStore<FeedState>()(() => EMPTY_FEED);

/** What a box takes as attachments: the size limit, max count; `faded` when the agent takes none. Null: no ＋. */
type Attach = { limit: number; maxFiles?: number; allowFiles?: boolean; faded?: boolean; asFiles?: boolean } | null;

function useCommands(draftKey: string, plain: boolean) {
  const lang = useStore((s) => s.lang);
  // Subscribe to the active hub session's command list so slash commands appear as soon as the snapshot arrives.
  const hubCommands = useZustand(feed?.store ?? NO_FEED, (s) => (s.open && scoped(s.open.hubId, s.open.id) === draftKey ? s.snapshot?.session.commands : undefined));
  return plain ? [] : feed ? (hubCommands ?? []).map((c) => ({ name: `/${c.name}`, desc: c.description ?? "", interactive: c.interactive })) : commandsOf(lang);
}

interface BoxProps {
  draftKey: string;
  label: string;
  tall?: boolean;
  bare?: boolean;
  plain?: boolean;
  canSendEmpty?: boolean;
  /** Nothing to send to yet (no folder on the chosen machine). */
  blocked?: boolean;
  heldText?: string | undefined;
  autoFocus?: boolean;
  /**
   * Nothing can be sent (offline, hub out of reach, read-only): the box folds into one `composer-line`
   * strip, grey, `note` as its placeholder and Retry beside it. What was written (text and files) waits
   * out of sight and is back when the box opens again (states.md §2).
   */
  disabled?: boolean;
  note?: string | undefined;
  /** Before the note in the strip: the new-session page's small spinner while its device reconnects (states.md §3). */
  noteLead?: ReactNode;
  /** The box's one placeholder (states.md §4): “Reply to Claude Code”, “Describe the task”. */
  placeholder?: string | undefined;
  /** Attachments: the size limit; `faded` when the agent takes none (a shell: no ＋, picked ones stay grey and are not sent). Null: no ＋. */
  attach?: Attach;
  above?: ReactNode;
  /** Options at the lower left after ＋ (the permission mode) and at the lower right before send (agent, model). */
  left?: ReactNode;
  right?: ReactNode;
  /** Takes the send button's place while nothing can be sent (Retry, states.md §2). */
  retry?: ReactNode;
  /** Replaces the send button (stop and queue while working); submits through the same checks as Enter. */
  action?: (draft: { text: string; files: Picked[] }, send: () => void) => ReactNode;
  /** `@` looks for files in the session's folder (one `fs/search` per change); absent, `@` is just text. */
  mention?: MentionSearch | undefined;
  onSend: (text: string, files: Picked[]) => void;
}

/**
 * The text box both composers share (components §7): one rounded block with a thin edge and a soft
 * shadow. Enter sends, ⇧Enter is a new line; Enter while an input method is composing belongs to it.
 * A `/` at the start opens the agent's commands above the box, an `@` word the files `@` finds. Its edge darkens while it has the focus
 * and turns dashed while files are dragged over it.
 */
export function ComposerBox({
  draftKey,
  label,
  tall = false,
  bare = false,
  plain = false,
  canSendEmpty = false,
  blocked = false,
  heldText,
  autoFocus = false,
  disabled = false,
  note,
  noteLead,
  placeholder,
  attach = null,
  above,
  left,
  right,
  retry,
  action,
  mention,
  onSend,
}: BoxProps) {
  const availableCommands = useCommands(draftKey, plain);
  const t = useT();
  const [terminalHint, setTerminalHint] = useState(false);
  const listId = useId();
  const [text, setText] = useState(() => drafts.get(draftKey) ?? "");
  const [menus] = useState(() => ({ model: createRef<HTMLButtonElement>(), permissions: createRef<HTMLButtonElement>() }));
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const resize = useStripHeight(disabled);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || disabled) return;
    const n = selectOnMount.get(draftKey);
    const saved = draftSelections.get(draftKey);
    if (n !== undefined) {
      selectOnMount.delete(draftKey);
      box.focus({ preventScroll: true });
      box.setSelectionRange(0, n);
    } else if (saved) {
      box.setSelectionRange(saved.start, saved.end, saved.direction);
    }
    return () => {
      if (box.value && box.value === drafts.get(draftKey)) {
        draftSelections.set(draftKey, { start: box.selectionStart, end: box.selectionEnd, direction: box.selectionDirection });
      } else draftSelections.delete(draftKey);
    };
  }, [draftKey, disabled]);
  const { add, canAttach, drop, files, paste, sendable, setFiles, retryFile } = useAttachments(draftKey, attach, disabled);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const drag = useDragOver(canAttach, drop);
  const { found, search, fill } = useMentions(boxRef, disabled || heldText !== undefined ? undefined : mention);
  const update = (value: string, caret = value.length) => {
    setText(value);
    setTerminalHint(false);
    setDismissed(false);
    setActive(0);
    drafts.set(draftKey, value);
    search(value, caret);
  };
  const shown = heldText ?? text;
  const openCommand = (name: string) => {
    const menu = name === "/model" ? menus.model.current : name === "/permissions" ? menus.permissions.current : null;
    setDismissed(true);
    if (!menu || menu.disabled) return setTerminalHint(true);
    update(text.trim().replace(/^\/\S+\s*/, ""));
    menu.click();
  };
  const choices = disabled || dismissed ? [] : choicesFor(text, availableCommands, found);
  const pick = (choice: Choice | undefined) => {
    if (!choice) return;
    if (choice.kind === "command") return choice.interactive ? openCommand(choice.name) : update(`${choice.name} `);
    const next = fill(choice.mention);
    if (next) update(next.text, next.caret);
  };
  const ready = !blocked && !disabled && readyToSend(text, sendable, canSendEmpty);
  const clear = () => {
    update("");
    setFiles(files.filter((f) => f.tooBig));
  };
  const send = () => {
    if (!ready) return;
    const name = text.trim().split(/\s+/, 1)[0];
    if (name && availableCommands.some((c) => c.interactive && c.name === name)) return openCommand(name);
    onSend(text, sendable);
    clear();
  };

  return (
    <div
      {...drag}
      ref={resize}
      data-disabled={disabled ? "" : undefined}
      className={`composer-resize flex shrink-0 flex-col ${bare ? "" : "composer-block relative rounded-composer bg-surface"} ${tall && !disabled ? "min-h-composer" : ""}`}
    >
      {choices.length > 0 && <ChoiceList listId={listId} choices={choices} active={active} onPick={pick} onHover={setActive} />}
      {above}
      <Presence className="error-in">
        {terminalHint && !disabled && (
          <div role="status" className="flex select-text items-center gap-1 px-2 pt-1 text-small text-text">
            <Icon icon={CircleAlert} className="size-icon-sm text-err" />
            {t("errors.commandInteractive")}
          </div>
        )}
      </Presence>
      {files.length > 0 && !disabled && (
        <AttachedRow
          files={files}
          allowFiles={attach?.allowFiles !== false}
          faded={attach?.faded === true}
          retryFile={retryFile}
          allAsFiles={attach?.asFiles === true}
          onToggleAsFile={(f) => setFiles(files.map((x) => (x === f ? { ...x, asFile: !x.asFile } : x)))}
          onRemove={(f) => {
            if (f.url) URL.revokeObjectURL(f.url);
            setFiles(files.filter((x) => x !== f));
          }}
        />
      )}
      <div {...textLayout(disabled)}>
        {disabled && noteLead && <span className="-mr-1 flex shrink-0 pl-2">{noteLead}</span>}
        <textarea
          ref={boxRef}
          // biome-ignore lint/a11y/noAutofocus: the new-session page opens with the cursor in the prompt (components §11).
          autoFocus={autoFocus}
          rows={1}
          value={disabled ? "" : shown}
          readOnly={heldText !== undefined}
          aria-label={label}
          aria-controls={choices.length > 0 ? listId : undefined}
          aria-activedescendant={choices.length > 0 ? `${listId}-${active}` : undefined}
          spellCheck={false}
          disabled={disabled}
          // design-lint: allow H13 (the main boxes' one placeholder, states.md §4)
          placeholder={disabled ? note : placeholder}
          onPaste={paste}
          onChange={(e) => update(e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => boxKeys(e, { choices, active, setActive, dismiss: () => setDismissed(true), pick, send })}
          className={`grow-field block w-full flex-1 resize-none bg-transparent px-2 text-chat text-text outline-none placeholder:text-text3 disabled:text-text3 ${fieldHeight(disabled, tall)}`}
        />
        <CommandMenus value={menus}>
          <BottomRow imagesOnly={attach?.allowFiles === false} canAttach={canAttach} strip={disabled} left={left} right={right} onAdd={add}>
            {sendSlot({ disabled, retry, action: action && (() => action({ text, files: sendable }, send)), send: <SendButton ready={ready} onSend={send} /> })}
          </BottomRow>
        </CommandMenus>
      </div>
    </div>
  );
}

function readyToSend(text: string, files: readonly Picked[], canSendEmpty: boolean) {
  return !files.some((f) => f.upload !== undefined) && (canSendEmpty || text.trim() !== "" || files.length > 0);
}

/** The text and its row: stacked, or (nothing can be sent) side by side in one `composer-line` strip that grows only when the sentence wraps. */
const textLayout = (strip: boolean) => (strip ? { className: "flex min-h-composer-line items-center pr-(--strip-inset)", "data-strip": "" } : { className: "flex flex-1 flex-col" });

/** How tall the text may grow: the new-session page's taller box or the session's; in the strip, just the sentence. */
const fieldHeight = (strip: boolean, tall: boolean) => (strip ? "" : `pt-2 ${tall ? "max-h-composer-new-max" : "max-h-composer-max"}`);

/** The send button's place: Retry while nothing can be sent, the caller's (queue, stop) while busy, else send. */
function sendSlot({ disabled, retry, action, send }: { disabled: boolean; retry: ReactNode; action: (() => ReactNode) | undefined; send: ReactNode }): ReactNode {
  if (disabled) return retry;
  return action ? action() : send;
}

/** Files dragged over the box: it says so (a dashed edge, app.css) until they leave or are dropped. */
function useDragOver(canAttach: boolean, drop: (e: DragEvent) => void) {
  const [dragging, setDragging] = useState(false);
  return {
    "data-dragging": dragging ? "" : undefined,
    onDragOver: (e: DragEvent) => {
      if (!canAttach || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      setDragging(false);
      drop(e);
    },
  };
}

/** The files picked for one draft: dropped on the box, pasted, or chosen with ＋. They stay with the draft. */
function useAttachments(draftKey: string, attach: Attach, disabled: boolean) {
  const files = useSyncExternalStore(watchAttachments, () => attached.get(draftKey)) ?? [];
  const setFiles = (next: Picked[]) => setAttachments(draftKey, next);
  const stage = (batch: Picked[], retry = false) => {
    const hubId = unscoped(draftKey)?.hub;
    const upload = bridge()?.hub.uploadFile;
    const desktop = !!hubId && !!upload;
    const sample = desktop || retry ? null : new URLSearchParams(location.search).get("upload");
    const started = batch.map((p): Picked => {
      if (p.tooBig) return p;
      const { upload: _progress, ...file } = p;
      if (desktop) return { ...file, upload: 0 };
      if (sample === "hold") return { ...file, upload: file.size / 2 };
      return sample === "fail" ? { ...file, upload: "failed" } : file;
    });
    const stored = attached.get(draftKey) ?? [];
    setFiles(retry ? stored.map((p) => (p === batch[0] ? (started[0] ?? p) : p)) : [...stored, ...started]);
    if (hubId && upload) runDetached("attachment.stage", stageFiles(draftKey, started, hubId, upload));
  };
  const canAttach = attach !== null && !attach.faded && !disabled;
  const maxFiles = attach?.maxFiles ?? MAX_FILES;
  const add = (list: FileList | null) => {
    if (!list || !attach) return;
    const picked = [...list]
      .filter((f) => attach.allowFiles !== false || f.type.startsWith("image/"))
      .slice(0, Math.max(0, maxFiles - files.length))
      .map((f): Picked => {
        if (f.size > attach.limit) return { name: f.name, size: f.size, tooBig: true };
        const image = f.type.startsWith("image/");
        const mime = f.type || "application/octet-stream";
        return {
          name: f.name,
          size: f.size,
          mime,
          file: f,
          ...(image ? { image, url: URL.createObjectURL(f) } : {}),
        };
      });
    if (picked.length > 0) stage(picked);
  };
  const drop = (e: DragEvent) => {
    if (!canAttach || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    add(e.dataTransfer.files);
  };
  const paste = (e: ClipboardEvent) => {
    if (!canAttach || e.clipboardData.files.length === 0) return;
    e.preventDefault();
    add(e.clipboardData.files);
  };
  const sendable = attach?.faded
    ? []
    : forModel(
        files.filter((f) => !f.tooBig),
        attach?.asFiles !== true,
      );
  return { add, canAttach, drop, files, paste, sendable, setFiles, retryFile: (f: Picked) => stage([f], true) };
}

/**
 * The box's keys: while the list above it is open (commands, files) ↑↓ move in it, Enter and Tab take the lit
 * row and Esc puts the list away; otherwise Enter sends, ⇧Enter is a new line and Esc leaves the box.
 */
function boxKeys(
  e: KeyboardEvent<HTMLTextAreaElement>,
  keys: { choices: Choice[]; active: number; setActive: (i: number) => void; dismiss: () => void; pick: (choice: Choice | undefined) => void; send: () => void },
) {
  if (e.nativeEvent.isComposing) return;
  const { choices, active } = keys;
  if (choices.length > 0) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      keys.setActive((active + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      keys.pick(choices[active]);
      return;
    }
    if (e.key === "Escape") {
      keys.dismiss();
      return;
    }
  }
  if (e.key === "Escape") {
    keys.dismiss();
    e.currentTarget.blur();
  }
  if (e.key !== "Enter" || e.shiftKey) return;
  e.preventDefault();
  keys.send();
}

/** Click a thumbnail to preview it. Right-click for its send format and removal. */
function AttachedRow({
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
function BottomRow({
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
