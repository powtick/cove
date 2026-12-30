import { Check, ChevronRight, Copy, File, Folder, Lock, Trash2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { changedFiles, DELAY, type Disk, type Entry, inHome, isWindowsPlatform, list, parentOf, pathComparisonKey, samePathFor, within } from "../shared";
import { ContextMenu, type MenuActions, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { changedTree, remoteEntries } from "./entries";
import type { FileTarget } from "./home";
import { setPanel } from "./panels";
import { openFile, type Panel, reachable, setCursor, setExpanded, trashPath, treeRoot } from "./store";

/*
 * The tree (files.md §2, first level): from the folder at the top, folders first, each by name; one `row` per entry,
 * `small`, a step of `indent` per level. A folder has the disclosure arrow and its icon, a file its icon; git's
 * letter follows a changed file's name, a dot a folder with changes inside. A secret folder lists faded with a
 * lock and never opens. “Show Only Changed Files” keeps only the changed files and the folders above them, all
 * open. The tree keeps the focus and moves a cursor over its rows (↑↓, → ← open and close, ↩ opens).
 */

interface Row {
  entry: Entry;
  depth: number;
  open: boolean;
}

function rowsOf(disk: Disk | undefined, panel: Panel, only: boolean): Row[] {
  const platform = panel.platform ?? disk?.platform;
  const root = treeRoot(panel);
  const changed = only && panel.remote ? changedTree(panel.remote, root, platform) : undefined;
  const keep =
    only && disk
      ? new Set(
          changedFiles(disk, root)
            .flatMap((f) => [f, ...above(f, root, platform)])
            .map((p) => pathComparisonKey(platform, p)),
        )
      : null;
  const out: Row[] = [];
  const walk = (dir: string, depth: number) => {
    const got = disk ? list(disk, dir) : { entries: panel.remote ? remoteEntries(panel.remote, dir, changed, platform) : [] };
    if ("error" in got) return;
    for (const entry of got.entries) {
      if (keep && !keep.has(pathComparisonKey(platform, entry.path))) continue;
      const open = entry.kind === "dir" && !entry.denied && (only || panel.expanded.some((d) => samePathFor(platform, d, entry.path)));
      out.push({ entry, depth, open });
      if (open) walk(entry.path, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

/** The folders between `dir` and `path`. */
function above(path: string, dir: string, platform?: string): string[] {
  const up: string[] = [];
  for (let p = parentOf(path, platform); p && !samePathFor(platform, p, dir) && within(p, dir, platform); p = parentOf(p, platform)) up.push(p);
  return up;
}

const domId = (session: string, path: string) => `file-row-${session}-${encodeURIComponent(path)}`;

export function Tree({ session, panel, disk, only }: { session: FileTarget; panel: Panel; disk: Disk | undefined; only: boolean }) {
  const t = useT();
  const id = session.id;
  const platform = panel.platform ?? disk?.platform;
  const rows = rowsOf(disk, panel, only);
  const at = panel.cursor ? rows.findIndex((r) => samePathFor(platform, r.entry.path, panel.cursor ?? "")) : -1;
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const menu = useRef<MenuActions | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => menu.current?.close(), DELAY.copied);
    return () => clearTimeout(timer);
  }, [copied]);
  // The cursor's row stays in view as it moves.
  useEffect(() => {
    if (panel.cursor) document.getElementById(domId(id, panel.cursor))?.scrollIntoView({ block: "nearest" });
  }, [id, panel.cursor]);

  // The folder a link opened, once its row is drawn (its parents may still be loading): in the middle, so what is in it
  // shows below. Only once, so scrolling stays the reader's.
  const revealed = panel.reveal ? rows.find((r) => samePathFor(platform, r.entry.path, panel.reveal ?? ""))?.entry.path : undefined;
  useEffect(() => {
    if (!revealed) return;
    document.getElementById(domId(id, revealed))?.scrollIntoView({ block: "center" });
    setPanel(id, { reveal: null });
  }, [revealed, id]);

  const act = (row: Row) => {
    if (row.entry.denied) return;
    setCursor(id, row.entry.path);
    if (row.entry.kind === "dir") {
      if (!row.entry.denied && !only) setExpanded(id, row.entry.path, !row.open);
    } else if (row.entry.git !== "D") openFile(id, row.entry.path);
  };
  const move = (to: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
    if (next) setCursor(id, next.entry.path);
  };
  const horizontal = (row: Row, right: boolean) => {
    if (right) {
      if (row.entry.kind !== "dir" || row.entry.denied) return;
      if (!row.open && !only) setExpanded(id, row.entry.path, true);
      else if (rows[at + 1]?.depth === row.depth + 1) move(at + 1);
    } else if (row.open && !only) setExpanded(id, row.entry.path, false);
    else if (row.depth) setCursor(id, parentOf(row.entry.path, platform));
  };
  const keys = (e: KeyboardEvent) => {
    const row = rows[at];
    switch (e.key) {
      case "ArrowDown":
        move(at + 1);
        break;
      case "ArrowUp":
        move(at - 1);
        break;
      case "ArrowRight":
      case "ArrowLeft":
        if (row) horizontal(row, e.key === "ArrowRight");
        break;
      case "Enter":
        if (row) act(row);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const menuRow = menuPath ? rows.find((r) => samePathFor(platform, r.entry.path, menuPath)) : undefined;
  const home = panel.remote?.home;
  const canTrash = !!menuRow && !menuRow.entry.denied && menuRow.entry.git !== "D" && reachable(id) && (disk ? inHome(disk, menuRow.entry.path) : home && within(menuRow.entry.path, home, platform));
  return (
    <ContextMenu
      actions={menu}
      className="flex min-h-0 flex-1 flex-col"
      canOpen={(target) => {
        const path = target?.closest<HTMLElement>("[data-path]")?.dataset.path;
        if (!path) return false;
        setMenuPath(path);
        setCopied(false);
        return true;
      }}
      menu={
        menuRow && (
          <>
            <MenuItem
              icon={copied ? Check : Copy}
              closeOnClick={false}
              onClick={() => {
                if (copied) return;
                runDetached("copy_file_path", navigator.clipboard?.writeText(menuRow.entry.path));
                setCopied(true);
              }}
            >
              {t("files.copyPath")}
            </MenuItem>
            {canTrash && (
              <>
                <MenuSeparator />
                <MenuItem icon={Trash2} onClick={() => trashPath(id, menuRow.entry.path)}>
                  {t(isWindowsPlatform(platform) ? "files.recycle" : "files.trash")}
                </MenuItem>
              </>
            )}
          </>
        )
      }
    >
      <div
        ref={tree}
        role="tree"
        aria-label={t("files.title")}
        tabIndex={0}
        aria-activedescendant={at >= 0 ? domId(id, rows[at]?.entry.path ?? "") : undefined}
        onKeyDown={keys}
        className="group/tree min-h-0 flex-1 overflow-y-auto pb-2 outline-none"
        data-file-tree=""
      >
        {rows.length === 0 && only && <div className="flex h-row items-center px-3 text-small text-text3">{t("files.noChanges")}</div>}
        {rows.map((row, i) => (
          <TreeRow
            key={row.entry.path}
            domId={domId(id, row.entry.path)}
            row={row}
            cursor={i === at}
            selected={!!panel.file && samePathFor(platform, panel.file.path, row.entry.path)}
            menu={!!menuPath && samePathFor(platform, menuPath, row.entry.path)}
            onClick={() => act(row)}
          />
        ))}
      </div>
    </ContextMenu>
  );
}

/** Git's colors (foundations §“Git marks”): A and U `gitAdd`, M `gitMod`, D `text3`, its name struck through. */
export const GIT_TONE = { A: "text-git-add", U: "text-git-add", M: "text-git-mod", D: "text-text3" } as const;

function rowRing(menu: boolean, cursor: boolean) {
  if (menu) return "inset-ring inset-ring-ring";
  return cursor ? "group-focus-visible/tree:inset-ring group-focus-visible/tree:inset-ring-ring" : "";
}

function TreeRow({ domId, row, cursor, selected, menu, onClick }: { domId: string; row: Row; cursor: boolean; selected: boolean; menu: boolean; onClick: () => void }) {
  const t = useT();
  const { entry, depth, open } = row;
  const dir = entry.kind === "dir";
  const tone = entry.git ? GIT_TONE[entry.git] : entry.denied ? "text-text3" : "text-text";
  const ring = rowRing(menu, cursor);
  const label = entry.denied ? t("files.denied", { name: entry.name }) : entry.name;
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the tree takes the keys for every row.
    <div
      id={domId}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={selected}
      aria-expanded={dir && !entry.denied ? open : undefined}
      aria-label={entry.git ? `${label}, ${t(`files.git.${entry.git}`)}` : label}
      data-path={entry.path}
      data-git={entry.git}
      onClick={onClick}
      style={{ paddingLeft: `calc(${depth} * var(--spacing-indent) + var(--spacing-tight))` }}
      className={`selectable-row mx-1 flex h-row items-center gap-tight rounded-row pr-1 text-small ${ring}`}
    >
      {dir && !entry.denied ? <Icon icon={ChevronRight} className={`shrink-0 text-text3 ${open ? "rotate-90" : ""}`} /> : <span className="w-icon shrink-0" aria-hidden="true" />}
      <Icon icon={dir ? Folder : File} className="shrink-0 text-text3" />
      <MiddleText text={entry.name} className={`min-w-0 ${tone} ${entry.git === "D" ? "line-through" : ""}`} />
      {entry.git && <span className={`shrink-0 pl-tight font-mono text-caption ${GIT_TONE[entry.git]}`}>{entry.git}</span>}
      {entry.changed && <span className="git-dot shrink-0" role="img" aria-label={t("files.changedInside")} />}
      {entry.denied && <Icon icon={Lock} className="ml-auto shrink-0 text-text3" />}
    </div>
  );
}
