import { MessagesSquare } from "lucide-react";
import { Beside } from "../detail/Beside";
import { useT } from "../i18n";
import type { NewTask } from "../state";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";
import { Examples } from "./Examples";
import { PAGE, TaskBar } from "./TaskBar";
import { TaskForm } from "./TaskForm";
import { TaskPage } from "./TaskPage";
import { useCurrentTask, useTaskGroups } from "./use-tasks";

/** Automations (modules §2), listed in the sidebar: one's own page, a new one, or with none yet the examples; and next to it the session of a run. */
export function TasksPage() {
  const t = useT();
  const start = useStore((s) => s.newTask);
  const task = useCurrentTask();
  return (
    <div className="relative flex h-full min-w-0 flex-1">
      {start ? <NewPage key={start.domain} start={start} /> : task ? <TaskPage key={task.id} task={task} /> : <Nothing />}
      <Beside action={({ id, face }) => <IconButton icon={MessagesSquare} label={t("tasks.toSessions")} onClick={() => useStore.getState().openSession(id, face)} />} />
    </div>
  );
}

function NewPage({ start }: { start: NewTask }) {
  const t = useT();
  return (
    <main aria-label={t("tasks.new")} className={PAGE}>
      <TaskBar />
      <TaskForm start={start} />
    </main>
  );
}

/** With none in any shown domain, something to begin from; one on its way leaves the page empty for a moment. */
function Nothing() {
  const t = useT();
  const groups = useTaskGroups();
  const working = useStore((s) => s.domain);
  const none = groups.every((g) => g.tasks.length === 0);
  const domain = (groups.find((g) => g.domain.id === working) ?? groups[0])?.domain.id;
  return (
    <main aria-label={t("tasks.title")} className={PAGE} data-examples="">
      <TaskBar />
      <div className="task-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="task-column">{none && domain !== undefined && <Examples domain={domain} />}</div>
      </div>
    </main>
  );
}
