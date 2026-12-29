import { ChevronRight, CirclePlay, Ellipsis, History, Pause, Play, X } from "lucide-react";
import { useEffect } from "react";
import { holdKey } from "../data/tasks-web";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { sidebarOf } from "../room";
import { duration, isUsable, type Run, type Task } from "../shared";
import { useStore } from "../store";
import { DropMenu } from "../ui/ContextMenu";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { taskActions } from "./actions";
import { Held } from "./Held";
import { outcomeText } from "./outcome";
import { openRun } from "./store";
import { PAGE, TaskBar } from "./TaskBar";
import { TaskForm } from "./TaskForm";
import { CopyAndDelete } from "./TaskMenu";
import { Outcome, Stage, useNearTime, useShownRun, useWaiting } from "./TaskParts";
import { useRuns } from "./use-times";

/** One automation: its form, with what can be done to it next to its name, and every time it ran under it. */
export function TaskPage({ task }: { task: Task }) {
  const out = useStore((s) => !isUsable(s.snap, task.domain));
  const listed = useStore((s) => sidebarOf(s) === "docked");
  const { id, failed } = task;
  // On screen is seen: the rail's red dot for this failure goes out (modules §1).
  useEffect(() => {
    if (failed) taskActions.see(id);
  }, [id, failed]);
  return (
    <main aria-label={task.name} className={PAGE}>
      <TaskBar />
      <TaskForm
        task={task}
        start={{ domain: task.domain }}
        actions={(changed) => <Actions task={task} out={out} changed={changed} />}
        over={
          <div className="flex flex-col gap-1 not-empty:pb-2">
            <OpsBanner opKey={id} />
            {!listed && <OpsBanner opKey={holdKey(task.domain)} />}
            {!listed && <Held domain={task.domain} />}
          </div>
        }
      >
        <Runs task={task} out={out} />
      </TaskForm>
    </main>
  );
}

/** It runs as it is saved: with something changed it waits for that. */
function Actions({ task, out, changed }: { task: Task; out: boolean; changed: boolean }) {
  const t = useT();
  const { id, paused } = task;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {paused && <span className="text-small text-text3">{t("tasks.paused")}</span>}
      <Button icon={Play} disabled={out || changed} onClick={() => taskActions.run(id)}>
        {t("tasks.runNow")}
      </Button>
      <Button icon={paused ? CirclePlay : Pause} disabled={out} onClick={() => taskActions.pause(id, !paused)}>
        {t(paused ? "tasks.resume" : "tasks.pause")}
      </Button>
      <DropMenu
        label={t("detail.more")}
        align="end"
        disabled={out}
        className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
        trigger={<Icon icon={Ellipsis} />}
        menu={<CopyAndDelete task={task} />}
      />
    </div>
  );
}

/** Every run, the ones still waiting first, then newest first; one with a session opens it. */
function Runs({ task, out }: { task: Task; out: boolean }) {
  const t = useT();
  const { runs, older } = useRuns(task);
  return (
    <Stage icon={<Icon icon={History} />} title={t("tasks.runs")} last>
      {runs.length === 0 ? (
        <p className="m-0 text-base text-text3">{t("tasks.noRuns")}</p>
      ) : (
        <ol className="m-0 flex w-full list-none flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface p-0 shadow-raised">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} onCancel={run.state === "queued" && !out ? () => taskActions.cancel(task.id, run.id) : undefined} />
          ))}
        </ol>
      )}
      {older && (
        <span className="pt-1">
          <Button tone="ghost" onClick={older}>
            {t("sidebar.loadMore")}
          </Button>
        </span>
      )}
    </Stage>
  );
}

/** The whole row opens its session, from a button under its words; a queued one can be cancelled at its end. */
function RunRow({ run, onCancel }: { run: Run; onCancel: (() => void) | undefined }) {
  const t = useT();
  const near = useNearTime();
  const waiting = useWaiting(run);
  const { session } = run;
  const shown = useShownRun() === run.id;
  return (
    <li className="run-row text-base" data-task-run={run.state} data-opens={session ? "" : undefined} data-shown={shown ? "" : undefined}>
      {session && (
        <button
          type="button"
          aria-current={shown || undefined}
          aria-label={t("nav.labelWith", { name: near(run.at), state: outcomeText(t, run, waiting) })}
          onClick={() => openRun(run.id, session)}
          className="absolute inset-0 outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
        />
      )}
      <span className="text-text2">{near(run.at)}</span>
      <span className="flex min-w-0 items-center gap-1">
        <Outcome run={run} wrap={run.state === "failed"} />
      </span>
      <span className="run-more flex justify-end gap-2 text-text3">
        {run.by === "manual" && <span>{t("tasks.manual")}</span>}
        {run.took !== undefined && <span>{duration(run.took, t)}</span>}
      </span>
      <span className="run-end flex justify-end">
        {onCancel ? <IconButton icon={X} label={t("tasks.cancelRun")} small onClick={onCancel} /> : session && <Icon icon={ChevronRight} className="size-icon-sm text-text3" />}
      </span>
    </li>
  );
}
