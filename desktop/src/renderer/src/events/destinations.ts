import { agentOf } from "../../../shared/agents";
import { call } from "../data/cove";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { scoped } from "../data/view";
import { type Agent, hasChat, onlyDomain } from "../shared";
import { useStore } from "../store";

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
const LIMIT = 24;

/** IDs in this picker always belong to a single installation's domain. */
export async function targets(domain: string, kind: Kind, query = "", after?: string, session?: string): Promise<Page> {
  const snap = onlyDomain(useStore.getState().snap, domain);
  if (!live) return sample(snap, kind, query, after, session);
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

function sample(snap: ReturnType<typeof onlyDomain>, kind: Kind, query: string, after?: string, session?: string): Page {
  const items: Choice[] =
    kind === "topic"
      ? (snap.topics ?? []).map((t) => ({ id: t.id, title: t.name, lead: t.main, detail: snap.sessions.find((s) => s.id === t.main)?.repo ?? "" }))
      : [...snap.sessions, ...(query || session ? snap.archived : [])]
          .filter((s) => hasChat(s.agent) && (!session || s.id === session))
          .sort((a, b) => b.since.localeCompare(a.since))
          .map((s) => ({ id: s.id, title: s.title, agent: s.agent, detail: snap.machines.find((m) => m.id === s.machine)?.name ?? "" }));
  const hits = items.filter((t) => (t.title + " " + t.detail).toLowerCase().includes(query.trim().toLowerCase()));
  const start = Number(after ?? 0);
  return { items: hits.slice(start, start + LIMIT), ...(hits.length > start + LIMIT && { next: String(start + LIMIT) }) };
}
