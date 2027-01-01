import type { OpResult, PluginEvent } from "@cove/backend/ops";
import { useEffect, useRef } from "react";
import { runDetached } from "../../../shared/detached";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { keep, lookUp } from "../data/peers";
import { scoped, unscoped } from "../data/view";
import { useT } from "../i18n";
import { Card, CardRoom, CardSession, Unread, useCardRead } from "../inbox/Card";
import { useInbox } from "../inbox/store";
import { ask } from "../plugins/api";
import type { Matter } from "../shared";
import { useStore } from "../store";
import { type Destination, destinationOf, type Offers } from "./destinations";
import { Earlier } from "./Earlier";
import { EventAnswer } from "./EventAnswer";
import { EventBody } from "./EventBody";
import { cardOf, dismissEvent, keyOf, type Source, useEventDraft, useEventPanel } from "./panel";

/** An event as it was when its card opened: whatever comes after it is not on the card, nor in what its buttons do. */
export interface EventContent {
  readonly info: OpResult<"plugin/get">;
  readonly current: PluginEvent;
  /** How many wait with it from before. */
  readonly earlier: number;
  /** Where it goes unless something else is picked. */
  readonly to: Destination;
  readonly offers: Offers;
  /** Its last hand-over, where a person made one. */
  readonly receipt: string | undefined;
}

async function read({ domain, plugin, id }: Source): Promise<EventContent> {
  const [info, one] = await Promise.all([ask(domain, "plugin/get", { plugin }), ask(domain, "plugin/events", { plugin, event: id, limit: 1 })]);
  const [current] = one.items;
  if (!current) throw new CoveError("not_found");
  const { has_sessions = false, has_topics = false, previous = null } = one.destinations ?? {};
  return { info, current, earlier: Math.max(0, (one.entry_count ?? 1) - 1), to: destinationOf(previous), offers: { session: has_sessions, topic: has_topics }, receipt: one.delivery_id };
}

/** What waits in the inbox with a card's event, as it is now; `entry` is the hub's own id. */
const matterOf = (domain: string, entry: string | undefined, entries: readonly Matter[]) =>
  entry === undefined ? undefined : entries.find((one) => one.event !== undefined && one.domain === domain && (unscoped(one.id)?.id ?? one.id) === entry);

/** An event in the drawer (inbox §3): what it says, those before it, and a box to have an agent deal with it. */
export function EventCard({ source, covered }: { source: Source; covered: boolean }) {
  const { domain, id } = source;
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const { card, error, again } = useCardRead(domain, cardOf(source), () => read(source));
  const draft = useEventDraft(keyOf(source));
  const matter = useInbox((s) => matterOf(domain, card?.current.entry, s.entries));
  const given = draft.sent?.session ?? card?.current.session;
  const session = given === undefined ? undefined : live ? scoped(domain, given) : given;
  useGiven(session);
  const plugin = card?.info.plugin;
  return (
    <Card
      kind="event"
      id={id}
      domain={domain}
      icon={plugin?.icon ?? source.icon}
      plugin={plugin?.name ?? source.name}
      account={card?.current.account?.name ?? (!plugin?.accounts ? plugin?.account?.name : undefined)}
      title={card?.current.title ?? source.title}
      covered={covered}
      above={source.above === true}
      body={body}
      onClose={dismissEvent}
      footer={
        <>
          <CardSession id={session} title={t("detail.untitled")} device={undefined} open={(key) => openGiven(source, key)} leave={dismissEvent} />
          {card ? (
            <EventAnswer
              source={source}
              content={card}
              matter={draft.sent === undefined ? matter : undefined}
              leave={() => body.current?.focus({ preventScroll: true })}
              onSent={(key) => openGiven(source, key)}
            />
          ) : (
            <CardRoom />
          )}
        </>
      }
    >
      {card ? (
        <>
          <EventBody event={card.current} />
          {card.earlier > 0 && <Earlier domain={domain} current={card.current} count={card.earlier} />}
        </>
      ) : (
        <Unread error={error} again={again} />
      )}
    </Card>
  );
}

/** A session that was closed long ago is not in the lists: it is read by its id. */
function useGiven(session: string | undefined) {
  useEffect(() => {
    if (!live || session === undefined) return;
    const { snap } = useStore.getState();
    if ([...snap.sessions, ...snap.archived].some((one) => one.id === session)) return;
    runDetached(
      "events.session",
      lookUp(live, session).then(() => keep(session)),
    );
  }, [session]);
}

/** The session an event went to: over its card where the page has a drawer for it, else on its own page. */
function openGiven(source: Source, session: string): void {
  const { module, openBeside, openSession } = useStore.getState();
  const { open } = useEventPanel.getState();
  if (open[module] !== source) return;
  if (module !== "inbox" && module !== "plugins") {
    dismissEvent();
    return openSession(session);
  }
  if (source.above) useEventPanel.setState({ open: { ...open, [module]: { ...source, above: false } } });
  openBeside(session);
}
