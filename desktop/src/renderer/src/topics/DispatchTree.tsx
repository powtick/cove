import { Archive } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { type Found, SessionMenu } from "../detail/Detail";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { AgentMark, StatusMark } from "../marks/AgentMark";
import { topicPanes } from "../panes";
import { dispatchTree, type Session, sessionTitle, type Topic, type TopicNode } from "../shared";
import { RenameField } from "../sidebar/Rows";
import { useStore } from "../store";
import { MiddleText } from "../ui/MiddleText";
import { Fold, RowActions, RowEnd } from "./TopicRows";

/**
 * Who sent out whom in a topic (topics §2), in the order they were opened. Pressing the main session leaves it alone in
 * the middle, any other opens next to it. A session says where it works, for they are often on other devices and
 * branches. Closed ones with nothing open under them are put away under “Closed”.
 */
export function DispatchTree({ topic }: { topic: Topic }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const [closedOpen, setClosedOpen] = useState(false);
  const { tree, closed } = useMemo(() => dispatchTree(snap, topic), [snap, topic]);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => edgeFades(scroll.current), []);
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

/** A session with everything under it: the lines down the side are each branch's own (app.css `.topic-branch`). */
function Branch({ node, depth }: { node: TopicNode; depth: number }) {
  return (
    <div className="topic-branch" data-under={depth > 0 ? "" : undefined} style={{ "--depth": depth } as CSSProperties}>
      <Row node={node} depth={depth} />
      {node.kids.length > 0 && (
        <div>
          {node.kids.map((kid) => (
            <Branch key={kid.node.session.id} node={kid} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ node: { node, open, main }, depth }: { node: TopicNode; depth: number }) {
  const t = useT();
  const { session, attention, offline } = node;
  const selected = useStore((s) => {
    const { main: middle, beside } = topicPanes(s);
    return (beside ?? middle)?.id === session.id;
  });
  const renaming = useStore((s) => s.renaming === session.id);
  const { openBeside, closeBeside } = useStore.getState();
  const mark = <AgentMark agent={session.agent} attention={open ? attention : "idle"} />;
  const inset = { paddingLeft: `calc(var(--spacing) + ${depth} * var(--topic-step))` };
  const line = "topic-session flex min-w-0 flex-1 items-start gap-1 rounded-row pr-1 text-left text-base outline-none focus-visible:inset-ring focus-visible:inset-ring-ring";
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row with a button and its own menu.
    <div role="listitem" data-session={session.id} data-open={open ? "" : undefined} className={`group/row relative mx-1 flex rounded-row ${selected ? "bg-sel" : "hover:bg-fill"}`}>
      {renaming ? (
        <span className={line} style={inset}>
          {mark}
          <RenameField id={session.id} title={session.title} />
        </span>
      ) : (
        <button type="button" data-row="" aria-current={selected ? "true" : undefined} onClick={() => (main ? closeBeside() : openBeside(session.id))} className={line} style={inset}>
          {mark}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1">
              <span className={`min-w-0 flex-1 truncate ${!selected && attention === "idle" ? "text-text2" : "text-text"}`}>{sessionTitle(session, t)}</span>
              <RowEnd>{open && <StatusMark attention={attention} offline={offline} />}</RowEnd>
            </span>
            {open && <Place session={session} />}
          </span>
        </button>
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
