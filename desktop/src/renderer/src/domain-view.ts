import { mostUrgent, onlyDomain, type Snapshot } from "./shared";
import type { DomainMemory, State } from "./state";

type WindowView = Pick<State, "snap" | "domain" | "remembered" | keyof DomainMemory>;

/** The first time in a domain, select its most urgent session. Explicit new-session pages keep their draft. */
export function viewOfDomain(snap: Snapshot, domain: string | null, back?: DomainMemory): DomainMemory {
  const there = domain ? onlyDomain(snap, domain) : null;
  const detail = back?.detail;
  if (back && detail?.kind === "new") return back;
  if (back && detail?.kind === "session" && there && (there.sessions.some((x) => x.id === detail.id) || there.archived.some((x) => x.id === detail.id))) return back;
  const top = there && mostUrgent(there);
  return { detail: top ? { kind: "session", id: top.id, face: "chat" } : { kind: "empty" }, cursor: top ? `s:${top.id}` : null, reader: null, archiveOpen: back?.archiveOpen ?? false };
}

/** Switches, notification clicks and a fallback after leaving a domain restore the same view. */
export function enterDomain(snap: Snapshot, domain: string | null, remembered: State["remembered"]) {
  return { domain, remembered, ...viewOfDomain(snap, domain, domain ? remembered[domain] : undefined), searchOpen: false, query: "", renaming: null, drawer: null };
}

export function switched(s: WindowView, domain: string) {
  const remembered = s.domain ? { ...s.remembered, [s.domain]: { detail: s.detail, cursor: s.cursor, reader: s.reader, archiveOpen: s.archiveOpen } } : s.remembered;
  return enterDomain(s.snap, domain, remembered);
}
