import { Plus } from "lucide-react";
import { useMemo } from "react";
import { useT } from "../i18n";
import { PageBar } from "../nav/PageBar";
import { useShownDomains } from "../nav/scope";
import { describeRule, lastResult, nextRuns, runTime, type Task } from "../shared";
import { SidebarHead, type SidebarVariant } from "../sidebar/SidebarHead";
import { useStore } from "../store";
import { Button, ResultDot } from "../ui/Form";
import { IconButton } from "../ui/IconButton";
import { useTasks } from "./store";
import { TaskDetail } from "./TaskDetail";
import { TaskForm } from "./TaskForm";

/**
 * The scheduled-tasks module's main area (feedback 6): the chosen task's page or the form. The list is
 * the sidebar (TasksSidebar); the one-column layout shows the list as its own page instead.
 */
export function TasksPage() {
  const form = useTasks((s) => s.form);
  const count = useDomainTasks().length;
  if (count === 0 && !form) return <EmptyTasks />;
  return <main className="flex h-full min-w-0 flex-1 flex-col bg-canvas">{form ? <TaskForm key={form.id ?? "new"} /> : <TaskDetail />}</main>;
}

/** Picking something in the sidebar called over the main area puts it away. */
function putAway() {
  const s = useStore.getState();
  if (s.sidebar === "overlay") s.setSidebar("rail");
}

/** Every joined domain's tasks (modules §2), in the order the domains were joined. */
function useDomainTasks(): Task[] {
  const tasks = useTasks((s) => s.tasks);
  const domains = useShownDomains();
  return useMemo(() => domains.flatMap((d) => tasks.filter((task) => task.domain === d.id)), [tasks, domains]);
}

/** The one-column layout shows the task list as the module's page (with no task form or page over it). */
export function useTaskListIsPage(): boolean {
  const count = useDomainTasks().length;
  return useTasks((s) => s.view === "list" && !s.form) && count > 0;
}

/** Nothing scheduled: one button, nothing else (addition 7). */
function EmptyTasks() {
  const t = useT();
  const newTask = useTasks((s) => s.newTask);
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-canvas">
      <PageBar />
      <div className="flex flex-1 items-center justify-center pb-bar">
        <Button tone="primary" icon={Plus} onClick={newTask}>
          {t("tasks.new")}
        </Button>
      </div>
    </main>
  );
}

/**
 * The scheduled-tasks sidebar (feedback 6): “Scheduled Tasks” and ＋ on the first row, then every domain's tasks; with
 * two domains or more each domain's under its name, a caption with a thin rule as in the session list (modules §2).
 * ＋ makes a task in the domain the window works in.
 */
export function TasksSidebar({ variant }: { variant: SidebarVariant }) {
  const t = useT();
  const tasks = useDomainTasks();
  const domains = useShownDomains();
  const { newTask } = useTasks.getState();
  return (
    <>
      <SidebarHead variant={variant}>
        <h1 className="m-0 min-w-0 flex-1 truncate px-1 text-title text-text">{t("tasks.title")}</h1>
        <IconButton
          icon={Plus}
          label={t("tasks.new")}
          onClick={() => {
            newTask();
            putAway();
          }}
        />
      </SidebarHead>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {domains.length > 1 ? (
          domains.map((d) => {
            const mine = tasks.filter((task) => task.domain === d.id);
            return (
              mine.length > 0 && (
                <section key={d.id} aria-label={d.name} data-task-domain={d.id}>
                  <h2 className="mx-1 flex h-heading items-end gap-1 px-1 pb-1 text-small font-semibold text-text3">
                    <span className="min-w-0 truncate">{d.name}</span>
                    <span aria-hidden="true" className="mb-tight h-px min-w-1 flex-1 self-center bg-hair" />
                  </h2>
                  <TaskList tasks={mine} label={d.name} />
                </section>
              )
            );
          })
        ) : (
          <TaskList tasks={tasks} label={t("tasks.title")} />
        )}
      </div>
    </>
  );
}

function TaskList({ tasks, label }: { tasks: Task[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col p-0">
      {tasks.map((task) => (
        <li key={task.id} className="flex">
          <TaskRow task={task} />
        </li>
      ))}
    </ul>
  );
}

/** One task: last result's dot, the name; under it the rule in words and the next run. Paused fades the row. */
function TaskRow({ task }: { task: Task }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const now = useStore((s) => s.snap.now);
  const chosen = useTasks((s) => s.selected === task.id);
  const narrow = useStore((s) => s.tier === "narrow");
  const selected = chosen && !narrow;
  const select = useTasks((s) => s.select);
  const next = nextRuns(task.rule, task.tz, now, 1)[0];
  const when = task.paused ? t("tasks.paused") : next ? t("tasks.next", { when: runTime(next, task.tz, lang) }) : t("tasks.noNext");
  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      onClick={() => {
        select(task.id);
        putAway();
      }}
      className="selectable-row mx-1 flex min-w-0 flex-1 items-start gap-1 rounded-row px-1 py-1 text-left outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
    >
      <span className={`flex min-w-0 flex-1 flex-col ${task.paused ? "paused-task" : ""}`}>
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate text-base text-text">{task.name}</span>
          <ResultDot result={lastResult(task)} />
        </span>
        <span className={`truncate text-caption ${task.paused ? "text-text3" : "text-text2"}`}>{describeRule(task.rule, task.tz, t, lang)}</span>
        <span className="truncate text-caption text-text3">{when}</span>
      </span>
    </button>
  );
}
