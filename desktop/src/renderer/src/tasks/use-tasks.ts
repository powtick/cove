import { useMemo } from "react";
import { useDomainsOn } from "../nav/modules";
import type { Task } from "../shared";
import { useStore } from "../store";
import { useTasks } from "./store";

type Domain = ReturnType<typeof useDomainsOn>[number];

/** The shown domains that have automations, each with its own in the order they were made. */
export function useTaskGroups(): readonly { readonly domain: Domain; readonly tasks: readonly Task[] }[] {
  const domains = useDomainsOn("automations");
  const tasks = useTasks((s) => s.tasks);
  return useMemo(() => domains.map((domain) => ({ domain, tasks: tasks.filter((x) => x.domain === domain.id) })), [domains, tasks]);
}

/** The automation on the page: the one opened last, else the first one listed. One that is not here yet is on its way. */
export function useCurrentTask(): Task | undefined {
  const open = useStore((s) => s.task);
  const tasks = useTasks((s) => s.tasks);
  const groups = useTaskGroups();
  return open === null ? groups.flatMap((g) => g.tasks)[0] : tasks.find((x) => x.id === open);
}
