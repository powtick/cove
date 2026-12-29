import { CirclePlay, Copy, Pause, Play, Trash2 } from "lucide-react";
import { useT } from "../i18n";
import { isUsable, type Task, type Translate } from "../shared";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { taskActions } from "./actions";
import { useUnsaved } from "./written";

/** Deleted cannot be undone: the window's confirmation says its records go with it (states.md §6). */
function askDelete(t: Translate, task: Task): void {
  useConfirm.getState().open({
    title: t("tasks.deleteAsk", { name: task.name }),
    body: t(task.runs.length > 0 ? "tasks.deleteRunsToo" : "tasks.deleteNoUndo"),
    action: t("tasks.delete"),
    run: () => taskActions.remove(task.id),
  });
}

/** The end of its page's name row and of its row's menu. */
export function CopyAndDelete({ task }: { task: Task }) {
  const t = useT();
  return (
    <>
      <MenuItem icon={Copy} onClick={() => taskActions.duplicate(task.id)}>
        {t("tasks.duplicate")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={Trash2} danger onClick={() => setTimeout(() => askDelete(t, task), 0)}>
        {t("tasks.delete")}
      </MenuItem>
    </>
  );
}

/** The menu of an automation's row. */
export function TaskMenu({ task }: { task: Task }) {
  const t = useT();
  const out = useStore((s) => !isUsable(s.snap, task.domain));
  // A run takes what is saved: with something changed it waits for that, as on the page.
  const unsaved = useUnsaved(task);
  return (
    <>
      <MenuItem icon={Play} disabled={out || unsaved} onClick={() => taskActions.run(task.id)}>
        {t("tasks.runNow")}
      </MenuItem>
      <MenuItem icon={task.paused ? CirclePlay : Pause} disabled={out} onClick={() => taskActions.pause(task.id, !task.paused)}>
        {t(task.paused ? "tasks.resume" : "tasks.pause")}
      </MenuItem>
      {!out && <CopyAndDelete task={task} />}
    </>
  );
}
