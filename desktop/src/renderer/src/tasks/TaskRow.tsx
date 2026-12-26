import { CirclePlay, Pause, Play } from "lucide-react";
import { useT } from "../i18n";
import { describeRule, shortRule, type Task } from "../shared";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";
import { taskActions } from "./actions";
import { lastRun } from "./outcome";
import { RunStrip } from "./RunStrip";
import { openTask } from "./store";
import { Outcome, useNearTime, useTaskError, Who } from "./TaskParts";

/**
 * One automation as a line: when, what and where, how its last run went, its last runs, the next one. The whole line
 * opens its page; Run Now and Pause lie over its end under the pointer. `held`: its whole domain is paused;
 * `out`: its hub is out of reach, so nothing can be asked of it.
 */
export function TaskRow({ task, held, out }: { task: Task; held: boolean; out: boolean }) {
  const t = useT();
  const near = useNearTime();
  const local = useStore((s) => s.snap.time_zone);
  const next = held || task.paused ? undefined : task.next;
  const rule = describeRule(task.rule, task.tz, t, local);
  return (
    <li className="task-row text-base hover:bg-fill" data-task-row={task.id} data-paused={task.paused || held ? "" : undefined}>
      <button
        type="button"
        aria-label={t("nav.labelWith", { name: task.name, state: rule })}
        onClick={() => openTask(task.id)}
        className="absolute inset-0 rounded-[inherit] outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
      <span className="task-when truncate text-text" title={rule}>
        {shortRule(task.rule, t)}
      </span>
      <span className="task-what text-text2">
        <span className="min-w-0 truncate text-text">{task.name}</span>
        <span className="flex min-w-0 items-center gap-1">
          <Who task={task} />
        </span>
      </span>
      <span className="task-came">
        <Came task={task} />
      </span>
      <span className="task-strip">
        <RunStrip task={task} next={next} />
      </span>
      <span className="task-next text-text3" title={next && t("tasks.next", { when: near(next) })}>
        {next && near(next)}
      </span>
      <span className="task-acts">
        <IconButton icon={Play} label={t("tasks.runNow")} disabled={out} onClick={() => taskActions.run(task.id)} />
        <IconButton icon={task.paused ? CirclePlay : Pause} label={t(task.paused ? "tasks.resume" : "tasks.pause")} disabled={out} onClick={() => taskActions.pause(task.id, !task.paused)} />
      </span>
    </li>
  );
}

/** How it is going: what just could not be done, paused, or its last run, with how many wait behind it. */
function Came({ task }: { task: Task }) {
  const t = useT();
  const error = useTaskError(task.id);
  const run = lastRun(task);
  if (error) return <span className="min-w-0 truncate text-err">{error}</span>;
  if (task.paused && run?.state !== "running") return <span className="text-text2">{t("tasks.paused")}</span>;
  return (
    <>
      {task.failed && <span className="dot shrink-0" data-attention="error" aria-hidden="true" />}
      {run ? <Outcome run={run} /> : <span className="text-text3">{t("tasks.noRuns")}</span>}
      {task.queued > 0 && <span className="flex h-tag shrink-0 items-center rounded-tag bg-fill2 px-tight text-caption text-text2">{t("tasks.queued", { n: task.queued })}</span>}
    </>
  );
}
