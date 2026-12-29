import { type CSSProperties, type PointerEvent, useState } from "react";
import { useT } from "../i18n";
import { type Run, SIZE, type Task, type Translate } from "../shared";
import { useStore } from "../store";
import { outcomeText } from "./outcome";
import { openRun } from "./store";
import { useNearTime, useShownRun, useWaiting } from "./TaskParts";

/** How many runs a strip shows. */
const SHOWN = 12;
/** From one bar to the next: a bar and the gap after it. */
const STEP = SIZE["run-bar"] + SIZE.tight;

/** How much of the wait for the next run is over, since the last one. */
function waited(last: string, next: string, now: string): number {
  const whole = Date.parse(next) - Date.parse(last);
  return whole > 0 ? Math.min(1, Math.max(0, (Date.parse(now) - Date.parse(last)) / whole)) : 0;
}

const stripName = (t: Translate, runs: readonly Run[]) => {
  const failed = runs.filter((r) => r.state === "failed").length;
  return failed > 0 ? t("tasks.lastRunsFailed", { n: runs.length, k: failed }) : t("tasks.lastRuns", { n: runs.length });
};

/**
 * The last runs, oldest first, one bar each: a failure is red, one that never started is short, the rest are quiet.
 * After them the next run's place, filling up as its time comes. The bar under the pointer says when it was and what
 * came of it; pressed, its session opens. The page has the same runs in rows: the strip takes no focus.
 */
export function RunStrip({ task, next }: { task: Task; next: string | undefined }) {
  const t = useT();
  const near = useNearTime();
  const now = useStore((s) => s.snap.now);
  const [at, setAt] = useState<number | null>(null);
  const runs = task.runs
    .filter((r) => r.state !== "queued")
    .slice(0, SHOWN)
    .reverse();
  const run = at === null ? undefined : runs[at];
  const waiting = useWaiting(run);
  const shown = useShownRun();
  const latest = runs.at(-1);
  if (!latest) return null;
  const session = run?.session;
  const find = (e: PointerEvent<HTMLElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(Math.max(0, Math.min(runs.length - (next ? 0 : 1), Math.floor(x / STEP))));
  };
  return (
    <span className="run-strip">
      <button
        type="button"
        tabIndex={-1}
        aria-label={stripName(t, runs)}
        data-opens={session ? "" : undefined}
        className="run-bars"
        onPointerMove={find}
        onPointerLeave={() => setAt(null)}
        onClick={() => run && session && openRun(run.id, session)}
      >
        {runs.map((r, i) => (
          <span key={r.id} className="run-bar" data-run={r.state} data-on={at === i || shown === r.id ? "" : undefined} />
        ))}
        {next && <span className="run-bar" data-run="next" data-on={at === runs.length ? "" : undefined} style={{ "--waited": waited(latest.at, next, now) } as CSSProperties} />}
      </button>
      {at !== null && (run || next) && (
        <span role="tooltip" className="run-tip flex flex-col rounded-item bg-surface px-1 py-tight text-caption text-text2 shadow-pop" style={{ "--at": at } as CSSProperties}>
          <span className="tabular-nums">{run ? near(run.at) : t("tasks.next", { when: near(next ?? "") })}</span>
          {run && <span className={run.state === "failed" ? "text-err" : "text-text"}>{outcomeText(t, run, waiting)}</span>}
        </span>
      )}
    </span>
  );
}
