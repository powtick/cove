import { ChevronRight, CirclePlay, Copy, Ellipsis, Paperclip, Pause, PencilLine, Play, Trash2, X } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { holdKey } from "../data/tasks-web";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { PageBar } from "../nav/PageBar";
import { describeRule, duration, hasModel, isUsable, type NewAction, type Run, type Task, type Translate, writesCommands } from "../shared";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { taskActions } from "./actions";
import { Held, useHeld } from "./Held";
import type { TaskLaunch } from "./launch";
import { outcomeText } from "./outcome";
import { openEditor, openRun, showTaskList } from "./store";
import { Outcome, useNearTime, useShownRun, useWaiting, Who } from "./TaskParts";
import { useTaskLaunch } from "./use-task-launch";
import { useNextRuns, useRuns } from "./use-times";

/** Deleted cannot be undone: the window's confirmation says its records go with it (states.md §6). */
function askDelete(t: Translate, task: Task): void {
  useConfirm.getState().open({
    title: t("tasks.deleteAsk", { name: task.name }),
    body: t(task.runs.length > 0 ? "tasks.deleteRunsToo" : "tasks.deleteNoUndo"),
    action: t("tasks.delete"),
    run: () => taskActions.remove(task.id),
  });
}

/** One automation: when it runs and what it does, each part opening the dialog, then every time it ran. */
export function TaskPage({ task }: { task: Task }) {
  const t = useT();
  const out = useStore((s) => !isUsable(s.snap, task.domain));
  const { id, failed } = task;
  // On screen is seen: the rail's red dot for this failure goes out (modules §1).
  useEffect(() => {
    if (failed) taskActions.see(id);
  }, [id, failed]);
  return (
    <main aria-label={task.name} className="page flex h-full min-w-0 flex-1 flex-col bg-canvas" data-width="record">
      <PageBar back={showTaskList}>
        <span className="flex-1" />
        <Button icon={Play} disabled={out} onClick={() => taskActions.run(id)}>
          {t("tasks.runNow")}
        </Button>
        <Button icon={task.paused ? CirclePlay : Pause} disabled={out} onClick={() => taskActions.pause(id, !task.paused)}>
          {t(task.paused ? "tasks.resume" : "tasks.pause")}
        </Button>
        <DropMenu
          label={t("detail.more")}
          align="end"
          disabled={out}
          className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
          trigger={<Icon icon={Ellipsis} />}
          menu={
            <>
              <MenuItem icon={PencilLine} onClick={() => openEditor({ id, domain: task.domain })}>
                {t("tasks.edit")}
              </MenuItem>
              <MenuItem icon={Copy} onClick={() => taskActions.duplicate(id)}>
                {t("tasks.duplicate")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={Trash2} danger onClick={() => setTimeout(() => askDelete(t, task), 0)}>
                {t("tasks.delete")}
              </MenuItem>
            </>
          }
        />
      </PageBar>
      <div className="page-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="page-column flex flex-col gap-2">
          <h1 className={`m-0 flex items-baseline gap-1 px-1 text-h1 wrap-anywhere ${task.paused ? "text-text2" : "text-text"}`}>
            {task.name}
            {task.paused && <span className="shrink-0 text-small font-normal text-text3">{t("tasks.paused")}</span>}
          </h1>
          <OpsBanner opKey={id} />
          <OpsBanner opKey={holdKey(task.domain)} />
          <Held domain={task.domain} />
          <div className="flex shrink-0 flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface shadow-raised">
            <When task={task} disabled={out} />
            <What task={task} disabled={out} />
          </div>
          <Runs task={task} out={out} />
        </div>
      </div>
    </main>
  );
}

function Part({ name, disabled, onClick, children }: { name: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="task-part group/part px-2 py-1 text-left text-base outline-none hover:enabled:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
    >
      <span className="text-text3">{name}</span>
      <span className="flex min-w-0 flex-col gap-tight text-text">{children}</span>
      <Icon icon={PencilLine} className="mt-tight text-text3 opacity-0 group-hover/part:group-enabled/part:opacity-100 group-focus-visible/part:opacity-100" />
    </button>
  );
}

function When({ task, disabled }: { task: Task; disabled: boolean }) {
  const t = useT();
  const near = useNearTime();
  const local = useStore((s) => s.snap.time_zone);
  const held = useHeld(task.domain);
  const { at } = useNextRuns(task.domain, task.rule, task.tz);
  return (
    <Part name={t("tasks.trigger")} disabled={disabled} onClick={() => openEditor({ id: task.id, domain: task.domain, part: "trigger" })}>
      <span>{describeRule(task.rule, task.tz, t, local)}</span>
      {!task.paused && !held && at.length > 0 && (
        <span className="flex flex-wrap gap-x-2 text-text2">
          <span className="text-text3">{t("tasks.upcoming")}</span>
          {at.map((time) => (
            <span key={time}>{near(time)}</span>
          ))}
        </span>
      )}
      {task.parallel > 1 && <span className="text-text2">{t("tasks.atOnce", { n: task.parallel })}</span>}
      {task.full === "skip" && <span className="text-text2">{t("tasks.skips")}</span>}
    </Part>
  );
}

function What({ task, disabled }: { task: Task; disabled: boolean }) {
  const t = useT();
  const { action } = task;
  const command = action.kind === "new" && writesCommands(action.agent);
  return (
    <Part name={t("tasks.what")} disabled={disabled} onClick={() => openEditor({ id: task.id, domain: task.domain, part: "action" })}>
      <span className="flex flex-wrap items-center gap-x-1 text-text2">
        <Who task={task} />
        {action.kind === "new" && <Settings action={action} same={task.same} />}
      </span>
      <span className={`whitespace-pre-wrap wrap-anywhere ${command ? "font-mono text-code" : ""}`}>{action.prompt}</span>
      {action.attachments.length > 0 && (
        <span className="flex flex-wrap gap-1 pt-tight">
          {action.attachments.map((file) => (
            <span key={file.ref ?? file.name} className="flex h-tag max-w-full min-w-0 items-center gap-tight rounded-tag bg-fill2 px-1 text-caption text-text2">
              <Icon icon={Paperclip} className="size-icon-sm" />
              <MiddleText text={file.name} />
            </span>
          ))}
        </span>
      )}
      {task.closes && <span className="text-text2">{t("tasks.closes")}</span>}
      {task.quiet && <span className="text-text2">{t("tasks.quiet")}</span>}
    </Part>
  );
}

/** Whether its runs share a session, and what one starts with: a worktree of their own, the model and its effort, the permission mode. */
function Settings({ action, same }: { action: NewAction; same: boolean }) {
  const t = useT();
  const launch = useTaskLaunch(action);
  const said = [
    same && t("tasks.same"),
    action.own && t("tasks.own"),
    hasModel(action.agent) && modelText(action, launch),
    ...launch.left.map((o) => o.choices.find((c) => c.value === o.value)?.label),
  ];
  const text = said.filter(Boolean).join(" · ");
  return text && <span>· {text}</span>;
}

const modelText = ({ service, config }: NewAction, { label }: TaskLaunch) => (config.model ? [label(service ?? null, config.model), config.effort].filter(Boolean).join(" ") : "");

/** Every run, the ones still waiting first, then newest first; one with a session opens it. */
function Runs({ task, out }: { task: Task; out: boolean }) {
  const t = useT();
  const { runs, older } = useRuns(task);
  return (
    <section aria-label={t("tasks.runs")} className="flex shrink-0 flex-col items-start">
      <h2 className="m-0 flex h-row items-center px-1 text-small font-semibold text-text3">{t("tasks.runs")}</h2>
      {runs.length === 0 ? (
        <p className="m-0 px-1 text-base text-text3">{t("tasks.noRuns")}</p>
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
    </section>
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
