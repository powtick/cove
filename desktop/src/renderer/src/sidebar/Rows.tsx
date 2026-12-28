import { Archive, ChevronRight, Ellipsis, Folder, GitBranch, GitFork, Pin, SquarePen } from "lucide-react";
import { type MouseEvent, type ReactElement, type RefObject, useLayoutEffect, useRef } from "react";
import { useT } from "../i18n";
import { AgentMark, StatusMark } from "../marks/AgentMark";
import { HardwareMark } from "../marks/HardwareMark";
import { useShownDomains } from "../nav/scope";
import { rowDomId } from "../rows";
import { type Attention, connectionOf, DELAY, groupKey, hardwareOf, type NavRow, type Session, type SessionNode, type Snapshot, sessionTitle, type Translate } from "../shared";
import { useStore } from "../store";
import { HoverHint } from "../ui/Hint";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { foldable } from "./tree-keys";

type RowOf<K extends NavRow["kind"]> = Extract<NavRow, { kind: K }>;

/*
 * The session list's rows (components §1), all `base` (14) except the domain caption, told apart by weight, colour,
 * marks and indent rather than size or guide lines:
 *   Pinned / domain  a caption in `text3` (the pin's glyph, or a thin rule to the right edge), the chevron only when folded
 *   device           its hardware mark and name, medium `text`; the chevron on hover or when folded; “Offline” at the end
 *   repository       one indent step in: chevron, folder, the name medium `text` and its primary checkout's “· branch”
 *   worktree         chevron in the repository chevron's column, branch glyph in the folder's column, the branch (`small` `text2`)
 *   session          one shared deeper inset: the agent's mark under the worktree's name, the title, its state mark
 * Device and repository rows share size, weight and height.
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
  /** Suppress row hover hints while the pointer is pressed, a drag is lifted, a menu is open, or a session is renaming. */
  hintDisabled: boolean;
}

/** A selectable row: inset from the sidebar edge, rounded highlight. */
function rowClass(st: RowState, extra = "", hover = true) {
  const fill = st.selected ? "bg-sel" : hover ? "hover:bg-fill" : "";
  const ring = st.menu ? "inset-ring inset-ring-ring" : st.cursor ? "group-focus-visible/tree:inset-ring group-focus-visible/tree:inset-ring-ring" : "";
  return `group/row relative mx-1 flex h-row items-center gap-1 rounded-row px-1 ${fill} ${ring} ${extra}`;
}

function attrs(row: NavRow, st: RowState) {
  return { id: rowDomId(row.key), "data-row-key": row.key, "data-cursor": st.cursor ? "" : undefined };
}

/** A folded row's end: its most urgent session's mark, in a spinner-sized box. */
function Lead({ lead }: { lead: SessionNode | null }) {
  return lead ? <StatusEnd attention={lead.attention} offline={lead.offline} /> : null;
}

/** The disclosure: points right when folded, down when open. */
function Chevron({ open, className = "" }: { open: boolean; className?: string }) {
  return <Icon icon={ChevronRight} className={`text-text3 ${open ? "rotate-90" : ""} ${className}`} />;
}

/** “Pinned”: the pin and the word, a caption like the domains'; tapping folds it. */
export function PinsRow({ row, st }: { row: RowOf<"pins">; st: RowState }) {
  const t = useT();
  const name = t("sidebar.pinned");
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        role="treeitem"
        aria-level={1}
        aria-expanded={row.expanded}
        aria-selected="false"
        aria-label={t(row.expanded ? "a11y.expanded" : "a11y.collapsed", { name })}
        className={rowClass(st, "text-small font-semibold text-text3", false)}
      >
        <Icon icon={Pin} className="rotate-30" />
        <span className="min-w-0 truncate">{name}</span>
        <Chevron open={row.expanded} />
        <span className="flex-1" />
        <Lead lead={row.lead} />
      </div>
    </div>
  );
}

/** A domain: its name as a caption with a thin rule to the right edge; folded, a chevron and its most urgent mark. */
export function DomainRow({ row, st }: { row: RowOf<"domain">; st: RowState }) {
  const t = useT();
  const { domain } = row.node;
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        data-domain={domain.id}
        role="treeitem"
        aria-level={1}
        aria-expanded={row.expanded}
        aria-selected="false"
        aria-label={t(row.expanded ? "a11y.expanded" : "a11y.collapsed", { name: domain.name })}
        className={rowClass(st, "text-small font-semibold text-text3", false)}
      >
        <span className="min-w-0 truncate">{domain.name}</span>
        {!row.expanded && <Chevron open={false} />}
        <span aria-hidden="true" className="h-px min-w-1 flex-1 bg-hair" />
        <Lead lead={row.lead} />
      </div>
    </div>
  );
}

/** A device: its hardware mark and name; the chevron shows on hover and while folded; “Offline” when it is. */
export function DeviceRow({ row, st }: { row: RowOf<"device">; st: RowState }) {
  const t = useT();
  const { machine } = row.node;
  const foldable = row.node.repos.length > 0;
  const offline = machine.status === "offline";
  const name = offline ? t("a11y.detail", { name: machine.name, detail: t("devices.offline") }) : machine.name;
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div
        {...attrs(row, st)}
        data-device={machine.id}
        role="treeitem"
        aria-level={2}
        aria-expanded={foldable ? row.expanded : undefined}
        aria-selected="false"
        aria-label={foldable ? t(row.expanded ? "a11y.expanded" : "a11y.collapsed", { name }) : name}
        className={rowClass(st, "text-base font-medium text-text", foldable)}
      >
        <HardwareMark hardware={hardwareOf(machine)} className="text-text2" />
        <MiddleText text={machine.name} keep={6} className="min-w-0 shrink" tooltip={false} />
        {foldable && <Chevron open={row.expanded} className={row.expanded && !st.narrow ? "invisible group-hover/row:visible" : ""} />}
        <span className="flex-1" />
        {offline && <span className="shrink-0 text-caption font-normal text-text3">{t("devices.offline")}</span>}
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
 * A repository, one indent step in: the chevron, the folder, its name and the branch its primary checkout is on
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
  const hover = !st.narrow;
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
        aria-level={row.underPins ? 2 : 3}
        aria-expanded={foldable ? row.expanded : undefined}
        aria-selected="false"
        aria-label={t("a11y.detail", { name: title, detail: place })}
        className={rowClass(st, "text-base font-medium text-text", false)}
      >
        <span className="w-indent shrink-0" aria-hidden="true" />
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
        aria-level={row.repo.pinned ? 3 : 4}
        aria-expanded={canFold ? row.expanded : undefined}
        aria-selected="false"
        aria-label={`${group.repo} · ${name}`}
        className={rowClass(st, "text-small text-text2", false)}
      >
        <span className="w-indent shrink-0" aria-hidden="true" />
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
function StatusEnd({ attention, offline }: { attention: Attention; offline?: boolean | undefined }) {
  return (
    <span className="flex size-spin shrink-0 items-center justify-center">
      <StatusMark attention={attention} offline={offline} />
    </span>
  );
}

function sessionNames(session: Session, state: string, t: Translate) {
  const title = sessionTitle(session, t);
  const agent = t(`agent.${session.agent}`);
  const label = title === agent ? t("a11y.detail", { name: title, detail: state }) : t("a11y.session", { title, agent, state });
  return { title, label };
}

/**
 * Session: one shared inset, the agent's logo lined up with the worktree's and the repository's names, the title,
 * its state mark at the end (no time, components §1). A seen session's logo fades, keeping its colors, and its title
 * steps back to text2 when unselected. Out of reach the state is unknown: a hollow dot, read as “Device offline” when
 * it is the machine, “State unknown” when the hub.
 */
export function SessionRow({ row, st }: { row: RowOf<"session">; st: RowState }) {
  const t = useT();
  const renaming = useStore((s) => s.renaming === row.node.session.id);
  const machineOffline = useStore((s) => connectionOf(s.snap, row.node.session.machine) === "offline");
  const { session, attention } = row.node;
  const state = row.node.offline ? t(machineOffline ? "conn.deviceOffline" : "conn.unknown") : t(`state.${attention}`);
  const { title, label } = sessionNames(session, state, t);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div
      {...attrs(row, st)}
      data-attention={attention}
      role="treeitem"
      aria-level={(row.repo.pinned ? 3 : 4) + (row.headed ? 1 : 0)}
      aria-selected={st.selected}
      aria-label={label}
      className={rowClass(st, "text-base")}
    >
      <span className="w-indent shrink-0" aria-hidden="true" />
      <span className="w-icon shrink-0" aria-hidden="true" />
      <span className="w-icon shrink-0" aria-hidden="true" />
      <AgentMark agent={session.agent} attention={attention} />
      {renaming ? (
        <RenameField id={session.id} title={session.title} />
      ) : (
        <span className={`min-w-0 flex-1 truncate ${!st.selected && attention === "idle" ? "text-text2" : "text-text"}`}>{title}</span>
      )}
      <span className="relative flex w-hit shrink-0 items-center justify-end">
        <span className={`flex ${!st.narrow && !renaming ? "group-hover/row:invisible" : ""}`}>
          <StatusEnd attention={attention} offline={row.node.offline} />
        </span>
        {!st.narrow && !renaming && (
          <span className="absolute right-0">
            <HoverActions />
          </span>
        )}
      </span>
    </div>
  );
}

/** “Archive N”: a section title like the repo titles, that opens; closed by default. */
export function ArchiveRow({ row, st }: { row: RowOf<"archive">; st: RowState }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col justify-end">
      {/* biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it. */}
      <div {...attrs(row, st)} role="treeitem" aria-level={1} aria-expanded={row.open} aria-selected="false" className={rowClass(st, "text-base font-semibold text-text")}>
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

/** A closed session: a faded logo in its own colors and the title, nothing at the end. */
export function ArchivedRow({ row, st }: { row: RowOf<"archived">; st: RowState }) {
  const t = useT();
  const { session } = row.node;
  const { title, label } = sessionNames(session, t("state.idle"), t);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div {...attrs(row, st)} role="treeitem" aria-level={2} aria-selected={st.selected} aria-label={label} className={rowClass(st, "text-base")}>
      <span className="ml-indent flex shrink-0">
        <AgentMark agent={session.agent} attention="idle" />
      </span>
      <span className={`min-w-0 flex-1 truncate ${st.selected ? "text-text" : "text-text2"}`}>{title}</span>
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
