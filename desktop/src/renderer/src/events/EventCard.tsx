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
import { type Destination, type Offers, offersIn, targets } from "./destinations";
import { Earlier } from "./Earlier";
import { EventAnswer } from "./EventAnswer";
import { EventBody } from "./EventBody";
import { dismissEvent, keyOf, type Source, useEventDraft, useEventPanel } from "./panel";

export interface EventContent {
  readonly info: OpResult<"plugin/get">;
  /** The latest of those that wait together, as it was when the card opened. */
  readonly current: PluginEvent;
  /** Those before it, and where the first page of them starts. */
  readonly earlier: { readonly count: number; readonly after: string | undefined };
  /** Where it goes unless something else is picked. */
  readonly to: Destination;
  readonly offers: Offers;
}

/** The hub's own id of what waits. */
export const rawEntry = (entry: string | undefined) => (entry === undefined ? undefined : (unscoped(entry)?.id ?? entry));

async function read({ domain, plugin, id, entry }: Source): Promise<EventContent> {
  const group = rawEntry(entry);
  const [info, one, waiting, offers] = await Promise.all([
    ask(domain, "plugin/get", { plugin }),
    ask(domain, "plugin/events", { plugin, event: id, limit: 1 }),
    group === undefined ? undefined : ask(domain, "plugin/events", { plugin, entry: group, limit: 1 }),
    offersIn(domain),
  ]);
  const current = waiting?.items[0] ?? one.items[0];
  if (!current) throw new CoveError("not_found");
  const last = one.previous === undefined ? undefined : (await targets(domain, "session", { session: one.previous }).catch(() => undefined))?.items[0];
  return {
    info,
    current,
    earlier: { count: Math.max(0, (waiting?.total ?? 1) - 1), after: waiting?.next },
    to: last ? { mode: "session", session: last } : { mode: "new_session" },
    offers,
  };
}

/** What waits in the inbox of a card, as it is now. */
const matterOf = (source: Source, entries: readonly Matter[]) => {
  const entry = rawEntry(source.entry);
  return entry === undefined ? undefined : entries.find((one) => one.event !== undefined && one.domain === source.domain && rawEntry(one.id) === entry);
};

/** An event in the drawer (inbox §3): what it says, those before it, and a box to have an agent deal with it. */
export function EventCard({ source, covered }: { source: Source; covered: boolean }) {
  const { domain, id } = source;
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const { card, error } = useCardRead(domain, keyOf(source), () => read(source));
  const draft = useEventDraft(keyOf(source));
  const matter = useInbox((s) => matterOf(source, s.entries));
  const { sent = card?.current.session } = draft;
  const session = sent === undefined ? undefined : live ? scoped(domain, sent) : sent;
  useGiven(session);
  const plugin = card?.info.plugin;
  return (
    <Card
      kind="event"
      id={id}
      domain={domain}
      icon={plugin?.icon ?? source.icon}
      plugin={plugin?.name ?? source.name}
      account={plugin?.account?.name}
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
          {card.earlier.count > 0 && <Earlier domain={domain} plugin={source.plugin} entry={rawEntry(source.entry)} {...card.earlier} />}
        </>
      ) : (
        <Unread error={error} />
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
