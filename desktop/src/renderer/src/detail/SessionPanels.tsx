import type { useTimeline } from "../data/page";
import { FilePanel } from "../files/FilePanel";
import { useFiles } from "../files/store";
import type { Session } from "../shared";
import { canDock, sessionRoom } from "../state";
import { useStore } from "../store";
import type { Transcript } from "../transcript";
import { PendingCard } from "./Cards";
import type { Found } from "./Detail";
import { Reader } from "./Reader";

/** Below the docked width the panel replaces the page. A plan keeps its pending approval controls. */
export function fullPage({
  session,
  files,
  reader,
  card,
  transcript,
  online,
  timeline,
}: {
  session: Session;
  files: ReturnType<typeof usePanels>["files"];
  reader: ReturnType<typeof usePanels>["reader"];
  card: Transcript["pending"];
  transcript: Transcript;
  online: boolean;
  timeline: ReturnType<typeof useTimeline>;
}) {
  if (files) return <FilePanel session={session} panel={files} docked={false} room={0} offline={!online} />;
  if (reader?.kind !== "plan") return null;
  const footer =
    card?.kind === "plan" ? (
      <div className="bottom-fade relative mx-auto w-full max-w-content shrink-0 px-4 pb-3">
        <div className="bottom-area flex flex-col">
          <PendingCard key={session.id} session={session} card={card} interaction={timeline?.card} />
        </div>
      </div>
    ) : undefined;
  return <Reader reader={reader} transcript={transcript} docked={false} footer={footer} />;
}

export function usePanels({ session, live }: Found) {
  const wide = useStore(canDock);
  const reader = useStore((s) => (s.reader?.id === session.id ? s.reader : null));
  const files = useFiles((s) => (live && s.panels[session.id]?.open ? s.panels[session.id] : undefined));
  return { wide, reader, files, room: useStore(sessionRoom) };
}
