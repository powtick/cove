import { useMemo } from "react";
import { useDomainsOn } from "../nav/modules";
import { type Snapshot, scopeOf, topicList } from "../shared";
import { useLayout } from "../sidebar/layout";
import { useStore } from "../store";

/** This client's topic order across all domains, narrowed by the domain filter. */
export function useTopics() {
  const topics = useStore((s) => s.snap.topics);
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  const layout = useLayout((s) => s.layout);
  return useMemo(() => topicList(topics ?? [], layout, scope), [topics, layout, scope]);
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
