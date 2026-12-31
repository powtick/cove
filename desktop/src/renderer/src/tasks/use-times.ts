import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import type { HubDataRuntime } from "../data/hub";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { previewRuleOp, type RunPage, readRunsOp, refreshedRuns } from "../data/task-ops";
import { nextRuns, type Rule, type Run, type Task } from "../shared";
import { useStore } from "../store";

/** Whether the domain can be asked now; what could not be read is read once it can. */
const useReachable = (domain: string) => useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub === undefined);

export interface Times {
  /** The next runs; empty while they are not known. */
  readonly at: readonly string[];
  /** The rule means nothing, or its time is over. */
  readonly invalid: boolean;
}
const UNKNOWN: Times = { at: [], invalid: false };
const NEVER: Times = { at: [], invalid: true };

type UseTimes = (domain: string, rule: Rule | undefined, tz: string) => Times;

/** The next runs of a rule. In the App the hub computes them; the last answer stays while the next is on its way. */
export const useNextRuns: UseTimes = live ? hubTimes(live) : useSampleTimes;

function useSampleTimes(_domain: string, rule: Rule | undefined, tz: string): Times {
  const now = useStore((s) => s.snap.now);
  if (!rule) return UNKNOWN;
  const at = nextRuns(rule, tz, now);
  return { at, invalid: at.length === 0 };
}

function hubTimes(runtime: HubDataRuntime): UseTimes {
  return (domain, rule, tz) => {
    const [times, setTimes] = useState(UNKNOWN);
    const reachable = useReachable(domain) && !!rule;
    const asked = JSON.stringify({ rule, tz });
    // Times pass: what is shown is read again as each of them does.
    const now = useStore((s) => s.snap.now);
    const past = times.at[0] !== undefined && times.at[0] <= now;
    // biome-ignore lint/correctness/useExhaustiveDependencies: `past` asks again
    useEffect(() => {
      if (!reachable) return;
      let current = true;
      const { rule, tz }: { rule: Rule; tz: string } = JSON.parse(asked);
      const ask = async () => {
        try {
          const at = await previewRuleOp(runtime, domain, rule, tz);
          if (current) setTimes({ at, invalid: at.length === 0 });
        } catch (error) {
          if (current) setTimes(error instanceof CoveError && error.name === "invalid_rule" ? NEVER : UNKNOWN);
        }
      };
      runDetached("task.preview", ask());
      return () => {
        current = false;
      };
    }, [domain, asked, reachable, past]);
    return times;
  };
}

export interface Runs {
  readonly runs: readonly Run[];
  /** Reads the ones before; absent when there are none, or not known yet. */
  readonly older?: () => void;
}

/** Every run of an automation, newest first, the queued ones too. */
export const useRuns: (task: Task) => Runs = live ? hubRuns(live) : (task) => ({ runs: task.runs });

function hubRuns(runtime: HubDataRuntime): (task: Task) => Runs {
  return (task) => {
    const { id } = task;
    const [read, setRead] = useState<{ id: string; page: RunPage }>();
    const reachable = useReachable(task.domain);
    const page = read?.id === id ? read.page : undefined;
    // Each run that starts, ends or queues changes the task, and `task` is a new object only then.
    // biome-ignore lint/correctness/useExhaustiveDependencies: `task` asks again
    useEffect(() => {
      if (!reachable) return;
      let current = true;
      const ask = readRunsOp(runtime, id).then(
        (first) => current && setRead((r) => ({ id, page: refreshedRuns(r?.id === id ? r.page : undefined, first) })),
        () => undefined, // The task's own latest runs stay on the page.
      );
      runDetached("task.runs", ask);
      return () => {
        current = false;
      };
    }, [id, task, reachable]);
    const after = page?.next;
    if (!page || after === undefined) return { runs: page?.runs ?? task.runs };
    const older = () =>
      runDetached(
        "task.runs.older",
        readRunsOp(runtime, id, after).then(
          (more) => setRead((r) => (r?.id === id && r.page.next === after ? { id, page: { runs: [...r.page.runs, ...more.runs], next: more.next } } : r)),
          () => undefined,
        ),
      );
    return { runs: page.runs, older };
  };
}
