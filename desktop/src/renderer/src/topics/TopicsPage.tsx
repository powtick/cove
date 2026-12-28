import { ListTree, X } from "lucide-react";
import type { ReactNode } from "react";
import { TOPICS_OPS } from "../data/ops-state";
import { type Found, SessionPane, TitleBar, useFound } from "../detail/Detail";
import { Loading } from "../detail/Loading";
import { NewSessionPage } from "../detail/NewSessionPage";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { topicPanes } from "../panes";
import { besideRoom } from "../room";
import { SIZE, sessionTitle, type Topic, topicCandidates, topicOf, topicOfSession } from "../shared";
import type { Pane } from "../state";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { IconButton } from "../ui/IconButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { askMakeTopic, askNewTopic, canMakeTopic } from "./edit";
import { Graph } from "./Graph";
import { useTopics } from "./use-topics";

/** How many sessions the empty page offers to make a topic of. */
const OFFERS = 5;

/**
 * The topics page (topics §3): a topic's main session in the middle, always; the graph; or nothing yet. Any
 * other session opens in the drawer at the right, with all a session's page has.
 */
export function TopicsPage() {
  const page = useStore((s) => s.topicPage);
  const topic = useStore((s) => (page.kind === "topic" || page.kind === "replace" ? topicOf(s.snap, page.id) : undefined));
  const beside = useStore((s) => topicPanes(s).beside?.id);
  const besideFace = useStore((s) => topicPanes(s).beside?.face);
  return (
    <div className="relative flex h-full min-w-0 flex-1 bg-win">
      {page.kind === "graph" ? <Graph /> : topic && page.kind === "topic" ? <Middle topic={topic} /> : topic && page.kind === "replace" ? <Replace key={page.seq} topic={topic} /> : <NoTopic />}
      {beside !== undefined && besideFace !== undefined && <Beside key={beside} pane={{ id: beside, face: besideFace }} />}
      <div className="topic-error">
        <OpsBanner opKey={TOPICS_OPS} />
      </div>
    </div>
  );
}

/** The topic's main session. Closed ones are read as the topic opens: until then its page is on its way. */
function Middle({ topic }: { topic: Topic }) {
  const t = useT();
  const found = useFound(topic.main);
  const face = useStore((s) => topicPanes(s).main?.face ?? "chat");
  if (found) return <SessionPane found={found} pane={{ id: topic.main, face }} />;
  return (
    <main data-pane="" className="flex h-full min-w-0 flex-1 flex-col bg-win">
      <TitleBar />
      <div className="conversation-column">
        <Loading label={t("detail.readingSession")} />
      </div>
    </main>
  );
}

/** Where the topic's next main session is started: the new-session page at the main one's place, its first message written already. */
function Replace({ topic }: { topic: Topic }) {
  const t = useT();
  const { openTopic } = useStore.getState();
  const back = () => openTopic(topic.id);
  return (
    <main data-pane="" className="flex h-full min-w-0 flex-1 flex-col bg-win">
      <TitleBar end={<IconButton icon={X} label={t("detail.back")} onClick={back} />} />
      <NewSessionPage from={{ kind: "session", id: topic.main }} replacing={topic} />
    </main>
  );
}

function NoTopic() {
  const t = useT();
  const { none } = useTopics();
  const snap = useStore((s) => s.snap);
  const offers = topicCandidates(snap, OFFERS).filter(({ session }) => canMakeTopic(snap, session));
  return (
    <main data-pane="" className="flex h-full min-w-0 flex-1 flex-col bg-win">
      <TitleBar />
      <div className="m-auto flex w-full max-w-list flex-col items-center gap-3 px-3 pb-bar">
        {none && <p className="m-0 text-base text-text2">{t("topics.none")}</p>}
        <Button tone="primary" onClick={askNewTopic}>
          {t("topics.new")}
        </Button>
        {none && offers.length > 0 && (
          <div className="flex w-full flex-col pt-1">
            {offers.map(({ session, sent }) => (
              <button
                key={session.id}
                type="button"
                data-offer={session.id}
                onClick={() => askMakeTopic(session.id)}
                className="pressable flex h-row items-center gap-1 rounded-row px-1 text-left text-base text-text outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
              >
                <AgentMark agent={session.agent} attention="done" />
                <span className="min-w-0 flex-1 truncate">{sessionTitle(session, t)}</span>
                <span className="shrink-0 text-small text-text3">{t("topics.sent", { n: sent })}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

/** The drawer: another session next to the main one or the graph; where there is no room for both it covers it. Its left edge drags. */
function Beside({ pane }: { pane: Pane }) {
  const t = useT();
  const found = useFound(pane.id);
  const width = useStore((s) => besideRoom(s).width);
  const max = useStore((s) => besideRoom(s).max);
  const over = useStore((s) => besideRoom(s).over);
  const { closeBeside, setBesideWidth } = useStore.getState();
  return (
    <aside data-beside={pane.id} data-over={over ? "" : undefined} aria-label={found ? sessionTitle(found.session, t) : undefined} className="topic-beside" style={{ width }}>
      {found ? (
        <SessionPane found={found} pane={pane} aside end={<BesideActions found={found} />} />
      ) : (
        <section data-pane={pane.id} className="flex h-full min-w-0 flex-1 flex-col">
          <TitleBar aside end={<IconButton icon={X} label={t("topics.closeBeside")} onClick={closeBeside} />} />
          <div className="conversation-column">
            <Loading label={t("detail.readingSession")} />
          </div>
        </section>
      )}
      {!over && (
        <ResizeHandle
          label={t("topics.resizeBeside")}
          side="left"
          width={width}
          min={SIZE["content-drag-min"]}
          max={max}
          reset={width}
          onWidth={(next) => setBesideWidth(Math.min(max, Math.max(SIZE["content-drag-min"], next)))}
          onReset={() => setBesideWidth(null)}
        />
      )}
    </aside>
  );
}

/** At the end of the drawer's bar: beside the graph, to the session's topic; and closing it. */
function BesideActions({ found }: { found: Found }): ReactNode {
  const t = useT();
  const topic = useStore((s) => (s.topicPage.kind === "graph" ? topicOfSession(s.snap, found.session.id) : undefined));
  const { openTopic, closeBeside } = useStore.getState();
  return (
    <>
      {topic && <IconButton icon={ListTree} label={t("topics.open", { name: topic.name })} onClick={() => openTopic(topic.id, found.session.id)} />}
      <IconButton icon={X} label={t("topics.closeBeside")} onClick={closeBeside} />
    </>
  );
}
