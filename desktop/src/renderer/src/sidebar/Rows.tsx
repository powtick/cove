import { Archive, ChevronRight, Ellipsis, Folder, GitBranch, GitFork, ListTree, Pin, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactElement, type RefObject, useLayoutEffect, useRef } from "react";
import { useT } from "../i18n";
import { StatusMark } from "../marks/AgentMark";
import { DomainMark } from "../marks/DomainMark";
import { HardwareMark } from "../marks/HardwareMark";
import { useShownDomains } from "../nav/scope";
import { rowDomId } from "../rows";
import { type Attention, connectionOf, DELAY, type DeviceNode, groupKey, hardwareOf, type NavRow, type SessionNode, type Snapshot } from "../shared";
import { useStore } from "../store";
import { HoverHint } from "../ui/Hint";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { foldable } from "./tree-keys";

export type RowOf<K extends NavRow["kind"]> = Extract<NavRow, { kind: K }>;

/*
 * The session list's rows (components §1), told apart by weight, colour, marks and indent rather than guide lines:
 *   Pinned / device  a caption (`caption` `text2`): the pin's glyph, or the domain's logo and the device; “Offline” at the end
 *   repository       from the same edge: chevron, folder, the name medium `text` and its primary checkout's “· branch”
 *   worktree         chevron and branch glyph in the repository's columns, the branch (`small` `text2`)
 *   session          one step in: the agent's mark under the repository's and the worktree's names, the title, how many
 *                    it sent out, its state mark; one another sent out one more step in
 *   “N more”         the sessions a repository leaves out
 *   in topics        at the end, a title that opens; its sessions with their topic's name
 */

export interface RowState {
  /** The keyboard cursor is here (outlined only while the list has keyboard focus). */
  cursor: boolean;
  /** This row's session is the one on the right. */
  selected: boolean;
  /** The context menu is open for this row. */
  menu: boolean;
  /** One-column layout: touch sizes, no hover-only controls. */
  narrow: boolean;
  /** Searching: every session is where it works, a topic's says which topic it is in. */
  searching: boolean;
  /** Suppress row hover hints while the pointer is pressed, a drag is lifted, a menu is open, or a session is renaming. */
  hintDisabled: boolean;
}

/** A selectable row: inset from the sidebar edge, rounded highlight. */
export function rowClass(st: RowState, extra = "", hover = true) {
  const fill = st.selected ? "bg-sel" : hover ? "hover:bg-fill" : "";
  const ring = st.menu ? "inset-ring inset-ring-ring" : st.cursor ? "group-focus-visible/tree:inset-ring group-focus-visible/tree:inset-ring-ring" : "";
  return `group/row relative mx-1 flex h-row items-center gap-1 rounded-row px-1 ${fill} ${ring} ${extra}`;
}

export function attrs(row: NavRow, st: RowState) {
  return { id: rowDomId(row.key), "data-row-key": row.key, "data-cursor": st.cursor ? "" : undefined };
}

/** A folded row's end: its most urgent session's mark, in a spinner-sized box. */
function Lead({ lead }: { lead: SessionNode | null }) {
  return lead ? <StatusEnd attention={lead.attention} offline={lead.offline} /> : null;
}

/** The disclosure: points right when folded, down when open. */
export function Chevron({ open, className = "" }: { open: boolean; className?: string }) {
  return <Icon icon={ChevronRight} className={`text-text3 ${open ? "rotate-90" : ""} ${className}`} />;
}

/** “Pinned”: the pin and the word, a caption like the devices'; tapping folds it. */
export function PinsRow({ row, st }: { row: RowOf<"pins">; st: RowState }) {
  const t = useT();
  const name = t("sidebar.pinned");
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        role="treeitem"
        aria-level={row.level}
        aria-expanded={row.expanded}
        aria-selected="false"
        aria-label={t(row.expanded ? "a11y.expanded" : "a11y.collapsed", { name })}
        className={rowClass(st, "text-caption text-text2")}
      >
        <Icon icon={Pin} className="rotate-30 text-text3" />
        <span className="min-w-0 truncate">{name}</span>
        <Chevron open={row.expanded} className={row.expanded && !st.narrow ? "invisible group-hover/row:visible" : ""} />
        <span className="flex-1" />
        <Lead lead={row.lead} />
      </div>
    </div>
  );
}

/** A device's domain and name, as its row and the line over a scrolled list say them; the hardware mark while one domain is shown. */
export function PlaceName({ device }: { device: DeviceNode }) {
  const several = useShownDomains().length > 1;
  return (
    <>
      <span className="flex w-icon shrink-0 items-center justify-center" title={several ? device.domain.name : undefined}>
        {several ? <DomainMark domain={device.domain} className="size-mark" /> : <HardwareMark hardware={hardwareOf(device.machine)} className="text-text3" />}
      </span>
      <MiddleText text={device.machine.name} keep={6} className="min-w-0 shrink" tooltip={false} />
    </>
  );
}

/** A device: its domain's logo and its name; the chevron shows on hover and while folded; “Offline” when it is. */
export function DeviceRow({ row, st }: { row: RowOf<"device">; st: RowState }) {
  const t = useT();
  const place = usePlace(row.node.machine);
  const canFold = foldable(row);
  const offline = row.node.machine.status === "offline";
  const name = offline ? t("a11y.detail", { name: place, detail: t("devices.offline") }) : place;
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        data-device={row.node.key}
        role="treeitem"
        aria-level={row.level}
        aria-expanded={canFold ? row.expanded : undefined}
        aria-selected="false"
        aria-label={canFold ? t(row.expanded ? "a11y.expanded" : "a11y.collapsed", { name }) : name}
        className={rowClass(st, "text-caption text-text2", canFold)}
      >
        <PlaceName device={row.node} />
        {canFold && <Chevron open={row.expanded} className={row.expanded && !st.narrow ? "invisible group-hover/row:visible" : ""} />}
        <span className="flex-1" />
        {offline && <span className="shrink-0 text-text3">{t("devices.offline")}</span>}
        <Lead lead={row.lead} />
      </div>
    </div>
  );
}

/** Where a checkout is, on hover anywhere on the row: anchored under the name, suppressed while dragging, renaming or in a menu. */
function PlaceHint({
  kind,
  title,
  place,
  path,
  anchor,
  disabled,
  children,
}: {
  kind: "main" | "worktree";
  title: string;
  place: string;
  path: string;
  anchor: RefObject<Element | null>;
  disabled: boolean;
  children: ReactElement<{ id?: string }>;
}) {
  const t = useT();
  const hint = (
    <>
      <span className="flex items-center gap-tight text-text3">
        <Icon icon={kind === "main" ? Folder : GitFork} className="size-icon-sm" />
        {t(kind === "main" ? "sidebar.mainCheckout" : "sidebar.worktree")}
      </span>
      <strong className="font-semibold text-text">{title}</strong>
      <span>{place}</span>
      {path && <span className="font-mono">{path}</span>}
    </>
  );
  return (
    <HoverHint delay={DELAY.hint} hint={hint} anchor={anchor} disabled={disabled}>
      {children}
    </HoverHint>
  );
}

/** “…” opens the row's context menu where the button is (the same menu as a right click). */
function openRowMenu(e: MouseEvent<HTMLButtonElement>) {
  e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom }));
}

/** A row's hover buttons (components §1): “…”, the same menu as a right click, and “New Session” there (§11). */
export function HoverActions({ onNew }: { onNew?: (() => void) | undefined }) {
  const t = useT();
  const button = "flex size-hit shrink-0 items-center justify-center rounded-item text-text3 outline-none hover:text-text";
  return (
    <span className="hidden h-icon shrink-0 items-center group-hover/row:flex" data-row-actions="">
      <button type="button" aria-label={t("detail.more")} title={t("detail.more")} onClick={openRowMenu} className={button}>
        <Icon icon={Ellipsis} className="size-icon" />
      </button>
      {onNew && (
        <button
          type="button"
          aria-label={t("sidebar.new")}
          title={t("sidebar.new")}
          onClick={(e) => {
            e.stopPropagation();
            onNew();
          }}
          className={button}
        >
          <Icon icon={SquarePen} className="size-icon" />
        </button>
      )}
    </span>
  );
}

/** “Domain · device”: where a repository is (a pinned one says it at its end); the device alone while one domain is shown. */
function usePlace(machine: { domain: string; name: string }) {
  const t = useT();
  const shown = useShownDomains();
  const domain = shown.find((d) => d.id === machine.domain)?.name ?? machine.domain;
  return shown.length === 1 ? machine.name : t("a11y.place", { domain, machine: machine.name });
}

/** A repository's primary checkout path, or its imported folder path when it has no worktree yet. */
function mainPathOf(snap: Snapshot, key: string): string {
  return snap.worktrees.find((w) => w.main && groupKey(w) === key)?.path ?? snap.projects?.find((p) => groupKey(p) === key)?.path ?? "";
}

/**
 * A repository: the chevron, the folder, its name and the branch its primary checkout is on
 * (“harbor · main”); under “Pinned” its domain and device at the end. Folded, its most urgent session's mark. Hover
 * swaps the end for “…” and “New Session”; only “…” while its device is out of reach.
 */
export function GroupRow({ row, st, onNew }: { row: RowOf<"group">; st: RowState; onNew: () => void }) {
  const t = useT();
  const nameRef = useRef<HTMLSpanElement>(null);
  const { group, repo } = row;
  const place = usePlace(group.machine);
  const reachable = useStore((s) => connectionOf(s.snap, group.machine.id) === "online");
  const path = useStore((s) => mainPathOf(s.snap, repo.key));
  const hover = !st.narrow && !group.home;
  const foldable = repo.branches.length > 0;
  const title = repo.mainBranch ? `${group.repo} · ${repo.mainBranch}` : group.repo;
  const offline = reachable ? "" : ` · ${t("devices.offline")}`;
  return (
    <PlaceHint kind="main" title={title} place={place + offline} path={path} anchor={nameRef} disabled={st.hintDisabled}>
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        data-project-header=""
        data-pinned={row.underPins ? "" : undefined}
        role="treeitem"
        aria-level={row.level}
        aria-expanded={foldable ? row.expanded : undefined}
        aria-selected="false"
        aria-label={t("a11y.detail", { name: title, detail: place })}
        className={rowClass(st, "text-base font-medium text-text", false)}
      >
        {foldable ? <Chevron open={row.expanded} /> : <span className="w-icon shrink-0" aria-hidden="true" />}
        <span ref={nameRef} className="flex min-w-0 shrink items-center gap-1">
          <Icon icon={Folder} className="text-text2" />
          <MiddleText text={group.repo} keep={6} className={`min-w-0 ${row.underPins ? "max-w-3/5 shrink-0" : "shrink"}`} tooltip={false} />
          {repo.mainBranch && <span className="min-w-0 shrink-4 truncate text-caption font-normal text-text3">· {repo.mainBranch}</span>}
        </span>
        {/* The end takes only the room the name and branch leave, so a pin's place gives way first (components §1). */}
        <span className={`flex min-w-0 flex-1 items-center justify-end gap-1 ${hover ? "group-hover/row:hidden" : ""}`}>
          {row.underPins && <span className="min-w-0 truncate text-caption font-normal text-text3">{place}</span>}
          <Lead lead={row.lead} />
        </span>
        {hover && <span className="hidden flex-1 group-hover/row:block" />}
        {hover && <HoverActions onNew={reachable ? onNew : undefined} />}
      </div>
    </PlaceHint>
  );
}

/**
 * A worktree (or the primary checkout, once moved below one): a chevron in the repository chevron's column, a branch
 * glyph in the folder's column and the branch name. Folded, its most urgent session's mark at the end. Hover swaps
 * the end for “…” and “New Session”; only “…” while its device is out of reach.
 */
export function BranchRow({ row, st, onNew }: { row: RowOf<"branch">; st: RowState; onNew: () => void }) {
  const t = useT();
  const nameRef = useRef<HTMLSpanElement>(null);
  const { branch, group } = row;
  const place = usePlace(group.machine);
  const reachable = useStore((s) => connectionOf(s.snap, group.machine.id) === "online");
  const name = branch.worktree.branch;
  const hover = !st.narrow;
  const canFold = foldable(row);
  return (
    <PlaceHint
      kind={row.primary ? "main" : "worktree"}
      title={`${group.repo} · ${name}`}
      place={reachable ? place : `${place} · ${t("devices.offline")}`}
      path={branch.worktree.path}
      anchor={nameRef}
      disabled={st.hintDisabled}
    >
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        role="treeitem"
        aria-level={row.level}
        aria-expanded={canFold ? row.expanded : undefined}
        aria-selected="false"
        aria-label={`${group.repo} · ${name}`}
        className={rowClass(st, "text-small text-text2", false)}
      >
        {canFold ? <Chevron open={row.expanded} /> : <span className="w-icon shrink-0" aria-hidden="true" />}
        <span ref={nameRef} className="flex min-w-0 flex-1 items-center gap-1">
          <Icon icon={row.primary ? GitBranch : GitFork} className="text-text3" />
          <MiddleText text={name} className="min-w-0 flex-1" tooltip={false} />
        </span>
        {row.lead && (
          <span className={`flex shrink-0 items-center justify-end ${hover ? "group-hover/row:hidden" : ""}`}>
            <Lead lead={row.lead} />
          </span>
        )}
        {hover && <HoverActions onNew={reachable ? onNew : undefined} />}
      </div>
    </PlaceHint>
  );
}

/** A row's state mark in a spinner-sized box, so a dot and the spinner share one center at the row's end. */
export function StatusEnd({ attention, offline }: { attention: Attention; offline?: boolean | undefined }) {
  return (
    <span className="flex size-spin shrink-0 items-center justify-center">
      <StatusMark attention={attention} offline={offline} />
    </span>
  );
}

/** Empty columns before a row's mark, one icon wide each. */
export const Steps = ({ n }: { n: number }) => <span className="shrink-0" aria-hidden="true" style={{ width: `calc(${n} * var(--spacing-icon) + ${n - 1} * var(--spacing))` }} />;

/** “N more”: the sessions a repository leaves out; pressing it narrows the list to the repository, which has them all. */
export function MoreRow({ row, st }: { row: RowOf<"more">; st: RowState }) {
  const t = useT();
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div {...attrs(row, st)} role="treeitem" aria-level={row.level} aria-selected="false" className={rowClass(st, "text-small text-text3 hover:text-text")}>
      <Steps n={2} />
      <span className="min-w-0 flex-1 truncate">{t("sidebar.others", { n: row.count })}</span>
      <Lead lead={row.lead} />
    </div>
  );
}

/** “Sessions in Topics N”: at the end of the list, folded; the dot of one that waits for the user or failed. */
export function TopicsRow({ row, st }: { row: RowOf<"topics">; st: RowState }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div {...attrs(row, st)} role="treeitem" aria-level={row.level} aria-expanded={row.expanded} aria-selected="false" className={rowClass(st, "text-base text-text2")}>
        <Icon icon={ListTree} className="text-text3" />
        <span className="min-w-0 truncate">{t("sidebar.inTopics")}</span>
        <span className="text-caption text-text3 tabular-nums">{row.count}</span>
        <Chevron open={row.expanded} />
        <span className="flex-1" />
        <Lead lead={row.lead} />
      </div>
    </div>
  );
}

/** “Archive N”: a section title like the repo titles, that opens; closed by default. */
export function ArchiveRow({ row, st }: { row: RowOf<"archive">; st: RowState }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div {...attrs(row, st)} role="treeitem" aria-level={row.level} aria-expanded={row.open} aria-selected="false" className={rowClass(st, "text-base font-semibold text-text")}>
        <span className="relative flex size-icon shrink-0 text-text2">
          <Icon icon={Archive} className={st.narrow ? "" : "group-hover/row:hidden group-data-cursor/row:hidden"} />
          {!st.narrow && <Icon icon={ChevronRight} className={`absolute inset-0 hidden group-hover/row:block group-data-cursor/row:block ${row.open ? "rotate-90" : ""}`} />}
        </span>
        <span className="min-w-0 truncate">{t("sidebar.archive")}</span>
        <span className="flex-1 text-caption font-normal text-text3 tabular-nums">{row.count}</span>
        {st.narrow && <Icon icon={ChevronRight} className={`text-text3 ${row.open ? "rotate-90" : ""}`} />}
      </div>
    </div>
  );
}

/** In-place rename: Enter keeps, Esc drops, leaving the field keeps. */
export function RenameField({ id, title }: { id: string; title: string }) {
  const t = useT();
  const ref = useRef<HTMLInputElement>(null);
  const commit = useStore((s) => s.commitRename);
  const cancel = useStore((s) => s.cancelRename);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  // Back to where it was renamed: the session list, or the row in a topic's tree.
  const backToList = () => (document.getElementById("session-tree") ?? document.querySelector<HTMLElement>(`[data-session="${CSS.escape(id)}"] [data-row]`))?.focus();
  return (
    <input
      ref={ref}
      defaultValue={title}
      aria-label={t("menu.rename")}
      spellCheck={false}
      autoComplete="off"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          commit(id, e.currentTarget.value);
          backToList();
        } else if (e.key === "Escape") {
          cancel();
          backToList();
        }
      }}
      onBlur={(e) => commit(id, e.currentTarget.value)}
      className="-ml-1 h-tag min-w-0 flex-1 rounded-item bg-fill2 px-1 text-base text-text outline-none inset-ring inset-ring-ring"
    />
  );
}
