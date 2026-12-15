import { Archive, ChevronRight, Ellipsis, Folder, Monitor, SquarePen } from "lucide-react";
import { type MouseEvent, useLayoutEffect, useRef } from "react";
import { useT } from "../i18n";
import { AgentMark, StatusMark } from "../marks/AgentMark";
import { rowDomId } from "../rows";
import { type Attention, connectionOf, type Row } from "../shared";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";

type RowOf<K extends Row["kind"]> = Extract<Row, { kind: K }>;

/*
 * Three levels, all `base` (14), each a step further in, told apart by weight, color and indent rather than
 * by size, words or lines (no guide lines, components §1):
 *   repo    semibold, text; a disclosure arrow and a plain folder icon at the left edge; a machine tag at the right
 *   branch  medium, text2; one `indent` step in, a disclosure arrow (no branch icon) and the name
 *   session regular, text; the agent's logo under the branch name, the title, its state mark at the end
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
}

/** A selectable row: inset from the sidebar edge, rounded highlight. Content starts 16 from the edge. */
function rowClass(st: RowState, height: string, extra = "") {
  const fill = st.selected ? "bg-sel" : "hover:bg-fill";
  const ring = st.menu ? "inset-ring inset-ring-ring" : st.cursor ? "group-focus-visible/tree:inset-ring group-focus-visible/tree:inset-ring-ring" : "";
  return `group/row relative mx-1 flex ${height} items-center gap-1 rounded-row px-1 ${fill} ${ring} ${extra}`;
}

function attrs(row: Row, st: RowState) {
  return { id: rowDomId(row.key), "data-row-key": row.key, "data-cursor": st.cursor ? "" : undefined };
}

/**
 * The left disclosure arrow is always visible for a foldable project. Hover swaps the tag for “…” (its context menu) and “New Session” (at its main checkout); only the menu remains when offline.
 */
export function GroupRow({ row, st, onNew }: { row: RowOf<"group">; st: RowState; onNew: () => void }) {
  const t = useT();
  const { group } = row;
  const place = t("a11y.place", { domain: group.domain.name, machine: group.machine.name });
  const reachable = useStore((s) => connectionOf(s.snap, group.machine.id) === "online");
  const hover = !st.narrow;
  const expanded = useStore((s) => s.expanded[row.key] !== false);
  const searching = useStore((s) => !!s.query.trim());
  const foldable = group.branches.length > 0;
  const label = (
    <>
      <Icon icon={Folder} className="text-text2" />
      <MiddleText text={group.repo} keep={6} className="min-w-0 flex-1" tooltip={false} />
      <span className={`flex h-tag max-w-2/5 min-w-0 shrink-0 items-center gap-tight rounded-tag bg-fill px-tight text-caption font-normal text-text3 ${hover ? "group-hover/row:hidden" : ""}`}>
        <Icon icon={Monitor} className="size-icon-sm" />
        <MiddleText text={group.machine.name} keep={6} />
      </span>
    </>
  );
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div
      {...attrs(row, st)}
      data-project-header=""
      role="treeitem"
      aria-level={1}
      aria-expanded={group.branches.length ? searching || expanded : undefined}
      aria-selected="false"
      aria-label={`${group.repo}, ${place}`}
      className={`group/row mx-1 flex h-group items-end rounded-row px-1 pb-1 ${st.cursor ? "group-focus-visible/tree:inset-ring group-focus-visible/tree:inset-ring-ring" : ""}`}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1 text-base font-semibold text-text">
        {foldable ? (
          <button type="button" tabIndex={-1} aria-label={group.repo} aria-expanded={searching || expanded} className="flex min-w-0 flex-1 items-center gap-1 text-left outline-none">
            <Icon icon={ChevronRight} className={`text-text3 ${searching || expanded ? "rotate-90" : ""}`} />
            {label}
          </button>
        ) : (
          <>
            <span className="w-icon shrink-0" aria-hidden="true" />
            {label}
          </>
        )}
        {hover && <HoverActions {...(reachable && { onNew })} />}
      </span>
    </div>
  );
}

/** “…” opens the row's context menu where the button is (the same menu as a right click). */
function openRowMenu(e: MouseEvent<HTMLButtonElement>) {
  e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom }));
}

/** A row's hover buttons (components §1): “…”, the same menu as a right click, and “New Session” there (§11). */
function HoverActions({ onNew }: { onNew?: () => void }) {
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

/**
 * Branch: one step in from its repo.
 * A collapsed branch shows its most urgent session's state mark at its end; nothing when all are idle.
 * Hover swaps the end for “…” and “New Session” on this branch
 * (components §1); not on a device out of reach, and the one-column layout has no hover controls.
 */
export function BranchRow({ row, st, onNew }: { row: RowOf<"branch">; st: RowState; onNew: () => void }) {
  const t = useT();
  const { branch, expanded } = row;
  const reachable = useStore((s) => connectionOf(s.snap, branch.worktree.machine) === "online");
  const lead = branch.lead;
  const name = branch.worktree.branch;
  const hoverSwap = !st.narrow && reachable;
  const end = expanded || !lead || (lead.attention === "idle" && !lead.offline) ? null : <StatusEnd attention={lead.attention} offline={lead.offline} />;
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div
      {...attrs(row, st)}
      role="treeitem"
      aria-level={2}
      aria-expanded={expanded}
      aria-selected={st.selected}
      aria-label={t(expanded ? "a11y.branchExpanded" : "a11y.branchCollapsed", { branch: name })}
      className={rowClass(st, "h-branch", "text-base font-medium text-text2 hover:text-text")}
    >
      <Icon icon={ChevronRight} className={`ml-indent text-text3 ${expanded ? "rotate-90" : ""}`} />
      <MiddleText text={name} className="flex-1" />
      {end && <span className={`flex shrink-0 items-center ${hoverSwap ? "group-hover/row:hidden" : ""}`}>{end}</span>}
      {hoverSwap && <HoverActions onNew={onNew} />}
    </div>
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

/**
 * Session: the main line. Logo under the branch name, title, its state mark at the end (no time, components §1). A seen
 * session's logo fades, keeping its colors, and its title steps back to text2 when unselected. Out of reach the state is unknown: a hollow
 * dot, read as “Device offline” when it is the machine, “State unknown” when the hub.
 */
export function SessionRow({ row, st }: { row: RowOf<"session">; st: RowState }) {
  const t = useT();
  const renaming = useStore((s) => s.renaming === row.node.session.id);
  const machineOffline = useStore((s) => connectionOf(s.snap, row.node.session.machine) === "offline");
  const { session, attention } = row.node;
  const state = row.node.offline ? t(machineOffline ? "conn.deviceOffline" : "conn.unknown") : t(`state.${attention}`);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div
      {...attrs(row, st)}
      data-attention={attention}
      role="treeitem"
      aria-level={3}
      aria-selected={st.selected}
      aria-label={t("a11y.session", { title: session.title || t("detail.untitled"), agent: t(`agent.${session.agent}`), state })}
      className={rowClass(st, "h-row", "text-base")}
    >
      {/* The branch icon's column, one step in: the logo lines up with the branch name. */}
      <span className="ml-indent w-icon shrink-0" aria-hidden="true" />
      <AgentMark agent={session.agent} attention={attention} />
      {renaming ? (
        <RenameField id={session.id} title={session.title} />
      ) : (
        <span className={`min-w-0 flex-1 truncate ${!st.selected && attention === "idle" ? "text-text2" : "text-text"}`}>{session.title || t("detail.untitled")}</span>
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
      <div {...attrs(row, st)} role="treeitem" aria-level={1} aria-expanded={row.open} aria-selected="false" className={rowClass(st, "h-branch", "text-base font-semibold text-text")}>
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
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div
      {...attrs(row, st)}
      role="treeitem"
      aria-level={2}
      aria-selected={st.selected}
      aria-label={t("a11y.session", { title: session.title || t("detail.untitled"), agent: t(`agent.${session.agent}`), state: t("state.idle") })}
      className={rowClass(st, "h-row", "text-base")}
    >
      <span className="ml-indent flex shrink-0">
        <AgentMark agent={session.agent} attention="idle" />
      </span>
      <span className={`min-w-0 flex-1 truncate ${st.selected ? "text-text" : "text-text2"}`}>{session.title || t("detail.untitled")}</span>
    </div>
  );
}

/** In-place rename: Enter keeps, Esc drops, leaving the field keeps. */
function RenameField({ id, title }: { id: string; title: string }) {
  const t = useT();
  const ref = useRef<HTMLInputElement>(null);
  const commit = useStore((s) => s.commitRename);
  const cancel = useStore((s) => s.cancelRename);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const backToList = () => document.getElementById("session-tree")?.focus();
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
