import { useMemo } from "react";
import { useDomainsOn } from "../nav/modules";
import { isOver, type Snapshot, scopeOf, type Topic } from "../shared";
import { useStore } from "../store";

/** The topics of the shown domains (modules §1 “Domain filter”), the oldest first: the ones that go on, and the ones with nothing open. */
export function useTopics(): { readonly going: readonly Topic[]; readonly over: readonly Topic[]; readonly none: boolean } {
  const topics = useStore((s) => s.snap.topics);
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  return useMemo(() => {
    const shown = (topics ?? []).filter((topic) => scope === null || topic.domain === scope);
    return { going: shown.filter((topic) => !isOver(topic)), over: shown.filter(isOver), none: shown.length === 0 };
  }, [topics, scope]);
}

/** What a topic can be made on: the shown domains that have topics. */
export function useTopicsSnapshot(): Snapshot {
  const snap = useStore((s) => s.snap);
  const domains = useDomainsOn("topics");
  return useMemo(() => {
    const shown = new Set(domains.map((d) => d.id));
    const machines = snap.machines.filter((m) => shown.has(m.domain));
    const on = new Set(machines.map((m) => m.id));
    const there = <T extends { machine: string }>(items: readonly T[]) => items.filter((it) => on.has(it.machine));
    return { ...snap, domains: snap.domains.filter((d) => shown.has(d.id)), machines, worktrees: there(snap.worktrees), sessions: there(snap.sessions), archived: there(snap.archived) };
  }, [snap, domains]);
}
