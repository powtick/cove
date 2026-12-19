import { Presence } from "../ui/Presence";
// The directory browser behind the new-session page's “Import Project…” (components §11): Cove's own, one level at a time on
// the chosen device. Where the folders come from is the caller's: the hub (`_cove/fs/browse`, `_cove/repo/add`) or the
// sample.

import { AlertCircle, ChevronLeft, ChevronRight, Folder, FolderGit, HardDrive } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { type BrowseEntry, type BrowseLevel, type BrowsePage, browseParent, type FolderSource } from "../data/create-ops";
import { CoveError } from "../data/link";
import { operationError } from "../data/messages";
import { useT } from "../i18n";
import { samePathFor, type Translate } from "../shared";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { Modal } from "../ui/Modal";

function browseErrorText(t: Translate, error: unknown): string {
  if (error instanceof CoveError) {
    if (error.name === "host_unreachable" || error.name === "not_connected") return t("newSession.deviceOffline");
    return operationError(t, error.name);
  }
  return t("errors.generic");
}

/** “Import Project…” in a dialog (`dialog-browse` × `dialog-browse-h`, states.md §5): Esc or a click outside closes it. */
export function FolderBrowser<T>({
  open,
  finalFocus,
  ...props
}: {
  open: boolean;
  source: FolderSource<T>;
  finalFocus?: () => HTMLElement | null | undefined;
  onSelect: (made: T) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Modal open={open} onClose={props.onClose} label={t("newSession.importProject")} className="h-dialog-browse-h max-h-full w-dialog-browse max-w-full" {...(finalFocus ? { finalFocus } : {})}>
      {open && <Browser {...props} />}
    </Modal>
  );
}

function Browser<T>({ source, onSelect, onClose }: { source: FolderSource<T>; onSelect: (made: T) => void; onClose: () => void }) {
  const t = useT();
  const { level, parent, back, canPickCurrent, selected, setSelected, loading, adding, error, load, pickPath } = useFolders(source, onSelect);
  const { path, items, next } = level;
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (list.current && path !== "") list.current.scrollTop = 0;
  }, [path]);
  const index = selected ? items.findIndex((entry) => samePathFor(level.platform, entry.path, selected)) : -1;
  const choice = items[index];
  const target = choice?.path ?? path;
  const busy = loading || adding !== null;
  const canPick = !busy && !!target && (choice ? !choice.imported : canPickCurrent);
  const canEnter = (entry: BrowseEntry) => !entry.imported || !entry.isRepo;
  const enter = (entry: BrowseEntry) => {
    if (!busy && canEnter(entry)) runDetached("fs.browse", load(entry.path));
  };
  const move = (step: number) => {
    const start = index < 0 && step < 0 ? items.length : index;
    const entry = items[start + step];
    if (entry) setSelected(entry.path);
    else if (step > 0 && next) runDetached("fs.browse", load(path, next));
  };
  useLayoutEffect(() => {
    if (!loading && path !== "") list.current?.focus({ preventScroll: true });
    if (index >= 0) list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, loading, path]);

  const action = choice ? (choice.isRepo ? 2 : 1) : 0;
  const labels = [t("newSession.useCurrentFolder"), t("newSession.useFolder"), t("newSession.addRepo")];
  return (
    <section
      data-folder-browser
      aria-label={t("newSession.importProject")}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onClick={(e) => {
        if (!(e.target instanceof Element)) return;
        const row = e.target.closest<HTMLElement>("[data-browse-entry]");
        if (!row) return;
        list.current?.focus();
        if (!busy) setSelected(row.dataset.browseEntry ?? null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (!busy && !e.metaKey && !e.ctrlKey && !e.altKey) {
          switch (e.key) {
            case "ArrowDown":
              move(1);
              break;
            case "ArrowUp":
              move(-1);
              break;
            case "ArrowLeft":
              back();
              break;
            case "ArrowRight":
              if (choice) enter(choice);
              break;
            case "Enter":
              if (e.target instanceof HTMLButtonElement) return;
              if (canPick) pickPath(target);
              break;
            default:
              return;
          }
          e.preventDefault();
        }
      }}
    >
      <div className="flex min-h-option items-center gap-1 border-b border-hair2 p-1">
        {path !== null && <Button tone="ghost" icon={ChevronLeft} label={t("newSession.parentFolder")} disabled={!parent || busy} onClick={back} />}
        <MiddleText className="font-mono text-code text-text2" text={path ?? t("newSession.thisPC")} />
      </div>
      <Presence className="error-in">
        {error && (
          <div role="alert" data-browse-error className="flex items-center gap-1 border-b border-hair2 bg-fill px-2 py-1 text-small text-err">
            <Icon icon={AlertCircle} />
            <span className="min-w-0 flex-1">{error}</span>
          </div>
        )}
      </Presence>
      <div
        ref={list}
        role="listbox"
        tabIndex={0}
        aria-label={t("newSession.folderPath")}
        aria-busy={loading}
        aria-activedescendant={index < 0 ? undefined : `${id}-${index}`}
        className="min-h-0 flex-1 overflow-y-auto px-1 py-tight outline-none"
      >
        {items.map((entry, i) => (
          <div
            role="option"
            tabIndex={-1}
            key={entry.path}
            id={`${id}-${i}`}
            data-browse-entry={entry.path}
            aria-selected={i === index}
            aria-disabled={busy}
            aria-label={entry.isRepo ? t("nav.labelWith", { name: entry.name, state: t("newSession.gitRepo") }) : undefined}
            onDoubleClick={() => enter(entry)}
            className={`flex h-menu-item items-center gap-1 rounded-item px-1 text-small outline-none select-none ${i === index ? "bg-sel" : "hover:bg-fill"} ${entry.imported ? "text-text3 aria-selected:text-text2" : "text-text"}`}
          >
            <Icon icon={path === null ? HardDrive : entry.isRepo ? FolderGit : Folder} className={entry.imported ? "text-text3" : "text-text2"} />
            <MiddleText text={entry.name} />
            {entry.imported && <span className="shrink-0 text-caption text-text3">{t("newSession.imported")}</span>}
            {canEnter(entry) && <Icon icon={ChevronRight} className="ml-auto size-icon-sm text-text3" />}
          </div>
        ))}
        {!items.length && <div className="grid h-full place-items-center text-small text-text3">{t(loading ? "newSession.loading" : "newSession.emptyFolder")}</div>}
        {next && (
          <div className="flex justify-center pt-tight">
            <Button tone="ghost" disabled={busy} onClick={() => runDetached("fs.browse", load(path, next))}>
              {t("newSession.loadMore")}
            </Button>
          </div>
        )}
      </div>
      <footer className="flex items-center justify-between gap-1 border-t border-hair2 px-2 py-1">
        <MiddleText text={target ?? ""} className="font-mono text-code text-text2" />
        <Button tone="primary" disabled={!canPick} onClick={() => pickPath(target)}>
          <span className="grid place-items-center">
            {labels.map((label, i) => (
              <span key={label} aria-hidden={i !== action} className="col-start-1 row-start-1 aria-hidden:invisible">
                {label}
              </span>
            ))}
          </span>
        </Button>
      </footer>
    </section>
  );
}

function useFolders<T>(source: FolderSource<T>, onSelect: (made: T) => void) {
  const t = useT();
  const [home, setHome] = useState<BrowsePage>();
  const [level, setLevel] = useState<BrowseLevel>({ path: "", items: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqSeq = useRef(0);

  const load = useCallback(
    async (targetPath: string | undefined, after?: string, restore?: string) => {
      const seq = ++reqSeq.current;
      setLoading(true);
      setError(null);
      try {
        const page = await source.browse(targetPath, after);
        if (seq !== reqSeq.current) return;
        if (targetPath === undefined) setHome(page);
        if (!after) setSelected(restore ?? null);
        setLevel((prev) => (after ? { ...page, items: [...prev.items, ...page.items] } : page));
      } catch (err) {
        if (seq !== reqSeq.current) return;
        setError(browseErrorText(t, err));
      } finally {
        if (seq === reqSeq.current) setLoading(false);
      }
    },
    [source, t],
  );

  useEffect(() => {
    runDetached("fs.browse", load(undefined));
  }, [load]);

  const parent = home ? browseParent(level, home) : null;
  // Going up from home is independent of whether the home folder can be imported.
  const canPickCurrent = home !== undefined && level.path !== null && parent !== null && !level.imported && !samePathFor(home.platform, level.path, home.path);
  const back = () => {
    if (parent === null || level.path === null || loading || adding !== null) return;
    if (typeof parent === "string") {
      runDetached("fs.browse", load(parent, undefined, level.path));
    } else {
      setError(null);
      setSelected(level.path);
      setLevel(parent);
    }
  };

  const pickPath = (targetPath: string | null) => {
    if (!targetPath || adding !== null) return;
    setAdding(targetPath);
    setError(null);
    runDetached(
      "repo.add",
      source
        .add(targetPath)
        .then((made) => onSelect(made))
        .catch((err: unknown) => setError(browseErrorText(t, err)))
        .finally(() => setAdding(null)),
    );
  };

  return { level, parent, back, canPickCurrent, selected, setSelected, loading, adding, error, load, pickPath };
}
