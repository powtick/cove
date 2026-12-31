import type { OpResult } from "@cove/backend/ops";
import { ListTree, MessagesSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { agentOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { call } from "../data/cove";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { scoped } from "../data/view";
import { type Agent, hasChat, onlyDomain } from "../shared";
import { useStore } from "../store";
import { sampleTopics } from "./sample";

export type Kind = "topic" | "session";
export type Mode = Kind | "new_topic" | "new_session" | "same";
export interface Choice {
  id: string;
  title: string;
  detail: string;
  agent?: Agent;
  lead?: string;
}

export interface Destination {
  mode: Mode;
  session?: Choice;
  topic?: Choice;
}
export interface Page {
  archivedOnly?: boolean;
  items: Choice[];
  next?: string | undefined;
}
/** Which kinds there are any of: what can be picked is known before a menu opens. */
export type Offers = Readonly<Record<Kind, boolean>>;

type Previous = NonNullable<OpResult<"plugin/events">["destinations"]>["previous"];

/** Where the last events of a thread went; a new session when nowhere, or where that is over. */
export function destinationOf(previous: Previous): Destination {
  if (!previous) return { mode: "new_session" };
  const { kind, id, title, agent, device = "", repo = "", lead } = previous;
  return kind === "topic"
    ? { mode: kind, topic: { id, title, detail: repo, ...(lead !== undefined && { lead }) } }
    : { mode: kind, session: { id, title, detail: device, ...(agent !== undefined && { agent: agentOf(agent) }) } };
}

/** What a form can offer, once it is known. */
export function useOffers(domain: string): Offers {
  const [offers, setOffers] = useState<Offers>(NO_OFFERS);
  useEffect(() => {
    let open = true;
    runDetached(
      "events.offers",
      offersIn(domain).then((read) => {
        if (open) setOffers(read);
      }),
    );
    return () => {
      open = false;
    };
  }, [domain]);
  return offers;
}
const NO_OFFERS: Offers = { session: false, topic: false };

async function offersIn(domain: string): Promise<Offers> {
  const any = (kind: Kind) =>
    targets(domain, kind).then(
      (page) => page.items.length > 0 || page.archivedOnly === true,
      () => false,
    );
  const [session, topic] = await Promise.all([any("session"), any("topic")]);
  return { session, topic };
}
/** As the rail has them. */
export const ICONS = { session: MessagesSquare, topic: ListTree } as const;
const LIMIT = 24;

/** What to look for, from where on; `session`: that one alone. */
interface Wanted {
  readonly query?: string;
  readonly after?: string | undefined;
  readonly session?: string | undefined;
}

/** IDs in this picker always belong to a single installation's domain. */
export async function targets(domain: string, kind: Kind, wanted: Wanted = {}): Promise<Page> {
  const { query = "", after, session } = wanted;
  const snap = onlyDomain(useStore.getState().snap, domain);
  if (!live) return sample(domain, kind, { query, after, session });
  const link = live.link(domain);
  if (!link?.ready) throw new CoveError("not_connected");
  const params = { recent: true, agents_only: true, query, limit: LIMIT, after };
  if (kind === "topic") {
    const result = await call(link, "topic/list", params);
    return { items: result.items.map((t) => ({ id: t.id, title: t.name, detail: t.repo ?? "", lead: t.main_session })), next: result.next };
  }
  const result = await call(link, "session/list", { ...params, session, include_archived: !!session || !!query.trim() });
  if (!session && !query && !after && !result.items.length) {
    const any = await call(link, "session/list", { agents_only: true, include_archived: true, limit: 1 });
    return { items: [], archivedOnly: any.items.length > 0 };
  }
  return {
    items: result.items.map((s) => ({
      id: s.summary.id,
      agent: agentOf(s.summary.agent.id),
      title: s.summary.title || s.summary.workspace?.name || "",
      detail: snap.machines.find((m) => m.id === scoped(domain, s.device))?.name ?? "",
    })),
    next: result.next,
  };
}

function sample(domain: string, kind: Kind, { query = "", after, session }: Wanted): Page {
  const { snap: all, lang } = useStore.getState();
  const snap = onlyDomain(all, domain);
  const items: Choice[] =
    kind === "topic"
      ? [
          ...(snap.topics ?? []).filter((t) => t.domain === domain).map((t) => ({ id: t.id, title: t.name, lead: t.main, detail: snap.sessions.find((s) => s.id === t.main)?.repo ?? "" })),
          ...sampleTopics(lang).map((t) => ({ id: t.name, title: t.name, lead: t.main, detail: t.repo })),
        ]
      : [...snap.sessions, ...(query || session ? snap.archived : [])]
          .filter((s) => hasChat(s.agent) && (!session || s.id === session))
          .sort((a, b) => b.since.localeCompare(a.since))
          .map((s) => ({ id: s.id, title: s.title, agent: s.agent, detail: snap.machines.find((m) => m.id === s.machine)?.name ?? "" }));
  const hits = items.filter((t) => (t.title + " " + t.detail).toLowerCase().includes(query.trim().toLowerCase()));
  const start = Number(after ?? 0);
  return { items: hits.slice(start, start + LIMIT), ...(hits.length > start + LIMIT && { next: String(start + LIMIT) }) };
}
