import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { connectionOf, type Session, sessionTitle, type Translate, topicOfSession } from "../shared";
import { useStore } from "../store";
import { attrs, HoverActions, RenameField, type RowOf, type RowState, rowClass, StatusEnd, Steps } from "./Rows";
import { SentOut } from "./SentOut";

function sessionNames(session: Session, state: string, t: Translate) {
  const title = sessionTitle(session, t);
  const agent = t(`agent.${session.agent}`);
  const label = title === agent ? t("a11y.detail", { name: title, detail: state }) : t("a11y.session", { title, agent, state });
  return { title, label };
}

/** What a session's row says before its state: its topic, or, under the one that sent it out, where else it works. */
function noteOf(row: RowOf<"session">, topic: string | undefined): string {
  if (topic !== undefined) return topic;
  if (!row.under) return "";
  const { repo, branch } = row.under;
  const [machine, from] = [row.group.machine, repo.group.machine];
  const elsewhere = row.repo.key !== repo.key;
  return [elsewhere ? row.group.repo : "", machine.id === from.id ? "" : machine.name, !elsewhere && row.branch.key !== branch.key ? row.branch.worktree.branch : ""].filter(Boolean).join(" · ");
}

/**
 * Session: the agent's logo lined up with the worktree's and the repository's names, the title, its state mark at the
 * end (no time, components §1). A seen session's logo fades, keeping its colors, and its title steps back to text2 when
 * unselected. Out of reach the state is unknown: a hollow dot, read as “Device offline” when it is the machine, “State
 * unknown” when the hub.
 */
export function SessionRow({ row, st }: { row: RowOf<"session">; st: RowState }) {
  const t = useT();
  const renaming = useStore((s) => s.renaming === row.node.session.id);
  const machineOffline = useStore((s) => connectionOf(s.snap, row.node.session.machine) === "offline");
  const found = useStore((s) => (st.searching ? topicOfSession(s.snap, row.node.session.id)?.name : undefined));
  const { session, attention } = row.node;
  const state = row.node.offline ? t(machineOffline ? "conn.deviceOffline" : "conn.unknown") : t(`state.${attention}`);
  const { title, label } = sessionNames(session, state, t);
  const note = noteOf(row, row.topic?.name ?? found);
  const hover = !st.narrow && !renaming;
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree keeps the focus and points at its rows with aria-activedescendant; a row never takes it.
    <div
      {...attrs(row, st)}
      data-attention={attention}
      role="treeitem"
      aria-level={row.level}
      aria-expanded={row.kids > 0 ? row.expanded : undefined}
      aria-selected={st.selected}
      aria-label={note ? t("a11y.detail", { name: label, detail: note }) : label}
      className={rowClass(st, "text-base")}
    >
      <Steps n={row.topic ? 1 : 2 + row.depth} />
      <AgentMark agent={session.agent} attention={attention} />
      {renaming ? (
        <RenameField id={session.id} title={session.title} />
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <span className={`min-w-0 truncate ${!st.selected && attention === "idle" ? "text-text2" : "text-text"}`}>{title}</span>
          {row.kids > 0 && <SentOut count={row.kids} open={row.expanded} lead={row.lead} onToggle={() => useStore.getState().setExpanded(row.key, !row.expanded)} />}
          {note && <span className={`row-note ${hover ? "group-hover/row:invisible" : ""}`}>{note}</span>}
        </span>
      )}
      <span className="relative flex w-hit shrink-0 items-center justify-end">
        <span className={`flex ${hover ? "group-hover/row:invisible" : ""}`}>
          <StatusEnd attention={attention} offline={row.node.offline} />
        </span>
        {hover && (
          <span className="absolute right-0">
            <HoverActions />
          </span>
        )}
      </span>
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
    <div {...attrs(row, st)} role="treeitem" aria-level={row.level} aria-selected={st.selected} aria-label={label} className={rowClass(st, "text-base")}>
      <Steps n={1} />
      <AgentMark agent={session.agent} attention="idle" />
      <span className={`min-w-0 flex-1 truncate ${st.selected ? "text-text" : "text-text2"}`}>{title}</span>
    </div>
  );
}
