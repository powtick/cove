import { useMemo } from "react";
import { isOver, scopeOf, type Topic } from "../shared";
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
