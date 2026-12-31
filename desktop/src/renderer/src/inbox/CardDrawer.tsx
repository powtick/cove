import { ChevronLeft } from "lucide-react";
import type { RefObject } from "react";
import { Beside, ToSessions } from "../detail/Beside";
import { EventCard } from "../events/EventCard";
import { cardOf, dismissEvent, useEventPanel } from "../events/panel";
import { useT } from "../i18n";
import { besideOf, type Pane } from "../panes";
import { topicOfSession } from "../shared";
import { useStore } from "../store";
import { ToTopic } from "../topics/ToTopic";
import { IconButton } from "../ui/IconButton";
import { useDrawerFocus } from "./drawer-focus";
import { PluginDecision } from "./PluginDecision";
import { openDecision, useInbox } from "./store";

/**
 * The drawer of the page on screen with a plugin's card (inbox §4, modules §6): a request's or an event's, and the
 * session opened from it over it, so Back finds the card as it was. The inbox and the plugins have no other drawer.
 */
export function CardDrawer({ page }: { page: RefObject<HTMLElement | null> }) {
  const t = useT();
  const module = useStore((s) => s.module);
  const beside = useStore((s) => besideOf(s)?.id);
  const event = useEventPanel((s) => s.open[module]);
  // The rows it goes back to come and go with the entries.
  const entries = useInbox((s) => s.entries);
  const approval = useInbox((s) => s.approval);
  const decision = useInbox((s) => (s.approval === undefined ? undefined : s.decisions[s.approval]));
  const request = module === "inbox" ? entries.find((entry) => entry.id === approval && entry.card === "plugin") : undefined;
  const card = event ? cardOf(event) : request?.id;
  const covered = beside !== undefined && event?.above !== true;
  // A session just made is here a moment after its drawer.
  const found = useStore(({ snap }) => beside !== undefined && [...snap.sessions, ...snap.archived].some((one) => one.id === beside));
  useDrawerFocus(page, { card, row: event ? event.row : request?.id, covered: card !== undefined && covered, found });
  const { closeBeside } = useStore.getState();
  const own = module === "inbox" || module === "plugins";
  return (
    <>
      {request && decision && <PluginDecision key={request.id + request.kind} entry={request} decision={decision} covered={covered || event !== undefined} />}
      {event && <EventCard key={card} source={event} covered={covered} />}
      {own && (
        <Beside
          start={card !== undefined && covered && <IconButton icon={ChevronLeft} label={t("inbox.backCard")} onClick={closeBeside} />}
          action={(pane) => <Away pane={pane} />}
          onClose={() => {
            openDecision(undefined);
            dismissEvent();
            closeBeside();
          }}
        />
      )}
    </>
  );
}

/** Out of the drawer: to the session's topic, or one in no topic to the sessions page. */
function Away({ pane }: { pane: Pane }) {
  const topic = useStore((s) => topicOfSession(s.snap, pane.id) !== undefined);
  return topic ? <ToTopic session={pane.id} /> : <ToSessions pane={pane} />;
}
