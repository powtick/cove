import { Archive } from "lucide-react";
import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Found, SessionMenu } from "../detail/Detail";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { AgentMark, StatusMark } from "../marks/AgentMark";
import { topicPanes } from "../panes";
import { callOf, dispatchRow, dispatchTree, type Session, type SessionNode, sessionTitle, type Topic, type TopicNode } from "../shared";
import { RenameField } from "../sidebar/Rows";
import { SentOut } from "../sidebar/SentOut";
import type { Store } from "../state";
import { useStore } from "../store";
import { MiddleText } from "../ui/MiddleText";
import { Fold, RowActions, RowEnd } from "./TopicRows";

/**
 * Who sent out whom in a topic (topics §2), in the order they were opened. Pressing the main session leaves it alone in
 * the middle, any other opens next to it. A session says where it works, for they are often on other devices and
 * branches. What a session sent out folds under it; opening one of those, from anywhere, unfolds its way there. Closed
 * ones with nothing open under them are put away under “Closed”.
 */
export function DispatchTree({ topic }: { topic: Topic }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const [closedOpen, setClosedOpen] = useState(false);
  const { tree, closed } = useMemo(() => dispatchTree(snap, topic), [snap, topic]);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => edgeFades(scroll.current), []);
  const shown = useStore(shownIn);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when another session is shown; folding stays the user's
  useEffect(() => {
    const { expanded, setExpanded } = useStore.getState();
    for (const id of (shown && wayTo(tree, shown)) || []) if (expanded[foldKey(id)] === false) setExpanded(foldKey(id), true);
  }, [shown]);
  // Until the closed ones are read the hub's number stands for them, less the ones the tree shows.
  const kept = countClosed(tree);
  const count = closed.length || Math.max(0, topic.closed - kept);
  return (
    // biome-ignore lint/a11y/useSemanticElements: nested rows with buttons and menus of their own.
    <div ref={scroll} role="list" aria-label={t("topics.sessions")} className="topic-tree tree-scroll min-h-0 flex-1 overflow-y-auto pb-2">
      {tree.map((node) => (
        <Branch key={node.node.session.id} node={node} depth={0} />
      ))}
      {count > 0 && (
        <Fold icon={Archive} name={t("topics.closed")} count={count} open={closedOpen} onToggle={() => setClosedOpen(!closedOpen)}>
          {closed.map((session) => (
            <Row key={session.id} node={{ node: { session, attention: "idle" }, open: false, main: false, kids: [] }} depth={0} />
          ))}
        </Fold>
      )}
    </div>
  );
}

const countClosed = (nodes: readonly TopicNode[]): number => nodes.reduce((n, node) => n + (node.open ? 0 : 1) + countClosed(node.kids), 0);

/** The session a topic's page is about now: the one in the drawer, else the main one. */
const shownIn = (s: Store) => {
  const { main, beside } = topicPanes(s);
  return (beside ?? main)?.id;
};

const foldKey = (session: string) => `t:${session}`;

/** The sessions a session is under, outermost first; null when it is not in the tree. */
function wayTo(nodes: readonly TopicNode[], id: string): string[] | null {
  for (const { node, kids } of nodes) {
    const under = node.session.id === id ? [] : wayTo(kids, id);
    if (under) return node.session.id === id ? under : [node.session.id, ...under];
  }
  return null;
}

const everyNode = (nodes: readonly TopicNode[]): SessionNode[] => nodes.flatMap((node) => [node.node, ...everyNode(node.kids)]);

/** A session with everything under it: the lines down the side are each branch's own (app.css `.topic-branch`). */
function Branch({ node, depth }: { node: TopicNode; depth: number }) {
  const unfolded = useStore((s) => s.expanded[foldKey(node.node.session.id)] ?? true);
  // The main session's are the topic: they do not fold.
  const open = node.main || unfolded;
  return (
    <div className="topic-branch" data-under={depth > 0 ? "" : undefined} style={{ "--depth": depth } as CSSProperties}>
      <Row node={node} depth={depth} unfolded={open} />
      {open && node.kids.length > 0 && (
        <div>
          {node.kids.map((kid) => (
            <Branch key={kid.node.session.id} node={kid} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ node: row, depth, unfolded = true }: { node: TopicNode; depth: number; unfolded?: boolean }) {
  const t = useT();
  const id = useId();
  const { node, open, main, kids } = row;
  const { session, attention, offline } = node;
  const { mainLabel, selected, quiet, showPlace } = dispatchRow(row, useStore(shownIn));
  const renaming = useStore((s) => s.renaming === session.id);
  const { openBeside, closeBeside, setExpanded } = useStore.getState();
  const under = main ? [] : everyNode(kids);
  const mark = <AgentMark agent={session.agent} attention={quiet ? "idle" : "done"} />;
  const inset = { paddingLeft: `calc(var(--spacing) + ${depth} * var(--topic-step))` };
  const line = "topic-session flex min-w-0 flex-1 items-start gap-1 pr-1 text-base";
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row with a button and its own menu.
    <div role="listitem" data-session={session.id} data-open={open ? "" : undefined} className={`group/row relative mx-1 flex rounded-row ${selected ? "bg-sel" : "hover:bg-fill"}`}>
      {renaming ? (
        <span className={line} style={inset}>
          {mark}
          <RenameField id={session.id} title={session.title} />
        </span>
      ) : (
        <>
          {/* The whole row is the button, under its words: what folds the sessions under it is a button of its own. */}
          <button
            type="button"
            data-row=""
            aria-labelledby={`${id}-name ${id}-state ${id}-place`}
            aria-current={selected ? "true" : undefined}
            onClick={() => (main ? closeBeside() : openBeside(session.id))}
            className="absolute inset-0 rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
          />
          <span className={`${line} pointer-events-none relative`} style={inset}>
            {mark}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-1">
                <span id={`${id}-name`} className={`min-w-0 flex-1 truncate ${!selected && quiet ? "text-text2" : "text-text"}`}>
                  {mainLabel ? t("topics.treeMain") : sessionTitle(session, t)}
                </span>
                {under.length > 0 && (
                  <span className={`pointer-events-auto ${unfolded ? "hidden group-hover/row:flex" : "flex"}`}>
                    <SentOut count={under.length} open={unfolded} lead={unfolded ? null : callOf(under)} onToggle={() => setExpanded(foldKey(session.id), !unfolded)} />
                  </span>
                )}
                <span id={`${id}-state`} className="flex">
                  <RowEnd>{open && <StatusMark attention={attention} offline={offline} />}</RowEnd>
                </span>
              </span>
              <span id={`${id}-place`} className="flex min-w-0">
                {showPlace && <Place session={session} />}
              </span>
            </span>
          </span>
        </>
      )}
      {!renaming && (
        <span className="topic-acts">
          <RowActions />
        </span>
      )}
    </div>
  );
}

/** Where a session works: device, repository, branch. Short of room the branch keeps the most. */
function Place({ session }: { session: Session }) {
  const device = useStore((s) => s.snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine);
  const parts = [device, session.repo].filter(Boolean);
  return (
    <span className="flex min-w-0 overflow-hidden text-caption whitespace-nowrap text-text3">
      {parts.map((part, i) => (
        <span key={part} className="flex min-w-row shrink-1000">
          {i > 0 && <Dot />}
          <span className="min-w-0 truncate">{part}</span>
        </span>
      ))}
      {session.branch && (
        <span className="flex min-w-0">
          <Dot />
          <MiddleText text={session.branch} keep={6} />
        </span>
      )}
    </span>
  );
}

const Dot = () => (
  <span className="shrink-0 px-tight" aria-hidden="true">
    ·
  </span>
);

/** The menu of a session in the tree: the one its title has. */
export function treeMenu(id: string, later: (run: () => void) => void) {
  const { snap } = useStore.getState();
  const live = snap.sessions.find((s) => s.id === id);
  const session = live ?? snap.archived.find((s) => s.id === id);
  if (!session) return null;
  const found: Found = { session, live: live !== undefined };
  return <SessionMenu found={found} later={later} />;
}
