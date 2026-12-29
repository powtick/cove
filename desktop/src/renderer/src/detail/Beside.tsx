import { ListTree, X } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { besidePane } from "../panes";
import { besideRoom, hasBeside } from "../room";
import { SIZE, sessionTitle, topicOfSession } from "../shared";
import type { Pane } from "../state";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { type Found, SessionPane, TitleBar, useFound } from "./Detail";
import { Loading } from "./Loading";

/**
 * The drawer of the page on screen (topics §3): a session next to a topic's main one, the graph or the inbox, with all
 * a session's page has. Where there is no room for both it covers the page. Its left edge drags.
 */
export function Beside() {
  const id = useStore((s) => (hasBeside(s) ? besidePane(s)?.id : undefined));
  const face = useStore((s) => besidePane(s)?.face);
  return id !== undefined && face !== undefined && <Drawer key={id} pane={{ id, face }} />;
}

function Drawer({ pane }: { pane: Pane }) {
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

/** At the end of the drawer's bar: beside anything but its own topic, to the session's topic; and closing it. */
function BesideActions({ found }: { found: Found }): ReactNode {
  const t = useT();
  const topic = useStore((s) => (s.module !== "topics" || s.topicPage.kind === "graph" ? topicOfSession(s.snap, found.session.id) : undefined));
  const { openTopic, closeBeside } = useStore.getState();
  return (
    <>
      {topic && <IconButton icon={ListTree} label={t("topics.open", { name: topic.name })} onClick={() => openTopic(topic.id, found.session.id)} />}
      <IconButton icon={X} label={t("topics.closeBeside")} onClick={closeBeside} />
    </>
  );
}
