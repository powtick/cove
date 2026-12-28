import type { useTimeline } from "../data/page";
import { enlargedOf } from "../files/enlarge";
import { FilePanel } from "../files/FilePanel";
import { useFiles } from "../files/store";
import { docksIn, roomFor } from "../room";
import type { Session } from "../shared";
import { readerOf } from "../state";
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
  const wide = useStore(docksIn);
  const reader = useStore((s) => readerOf(s, session.id));
  const files = useFiles((s) => (live && s.panels[session.id]?.open ? s.panels[session.id] : undefined));
  return { wide, reader, files, room: useStore((s) => roomFor(s, session.id)) };
}

/** Whether the session's file panel, or the attachment on its chat face, is enlarged over the whole window (files.md §1). */
export function useEnlarged(found: Found | null, face: "chat" | "terminal") {
  const wide = useStore(docksIn);
  const reader = useStore((s) => (face === "chat" ? readerOf(s, found?.session.id) : null));
  const files = useFiles((s) => (found?.live && s.panels[found.session.id]?.open ? s.panels[found.session.id] : undefined));
  return enlargedOf(wide, files, reader);
}
