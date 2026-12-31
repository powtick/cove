import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { useOpsState } from "../data/ops-state";
import { keep, lookUp, peerOf, usePeers } from "../data/peers";
import { unscoped } from "../data/view";
import { besideOf } from "../panes";
import { isUsable, loadTasks, scopeOf, type Task } from "../shared";
import type { NewTask } from "../state";
import { useStore } from "../store";
import { timed } from "./timed";
import { dropWritten, formKey } from "./written";

interface TasksState {
  /** Every domain's, in the order they were made (modules §2). */
  readonly tasks: readonly Task[];
  /** The domains whose tasks are all paused. */
  readonly held: readonly string[];
  /** The run pressed last: its session is in the drawer, while that one shows it. */
  readonly pressed: { readonly run: string; readonly session: string } | null;
}

/** The hub's tasks come from data/screens.ts; a browser tab shows the samples. */
const fresh = (): TasksState => {
  const { dataset, lang, snap } = useStore.getState();
  return { tasks: live ? [] : loadTasks(dataset, lang).map((task) => timed(task, snap.now)), held: [], pressed: null };
};

export const useTasks = create<TasksState>()(fresh);

if (!live) {
  useStore.subscribe((s, prev) => {
    if (s.dataset !== prev.dataset || s.lang !== prev.lang) useTasks.setState(fresh());
  });
}

/** Its page gives way to the first one listed (in a single column: to the list); one being written stays. */
const leave = () => useStore.setState((s) => ({ task: null, ...(s.newTask ? {} : { page: "list" as const }) }));
/** How long one that is not listed yet may be on its way, before the first one listed takes its page. */
const ON_ITS_WAY = 3000;

// One that is gone, deleted here or anywhere.
useTasks.subscribe(({ tasks }, prev) => {
  const { task } = useStore.getState();
  const has = (list: readonly Task[]) => list.some((x) => x.id === task);
  if (task !== null && has(prev.tasks) && !has(tasks)) leave();
});

// The domain filter hides the open one (modules §1 “Domain filter”), or the one being written, which is as it was when it is begun again.
useStore.subscribe((s, prev) => {
  const scope = s.scope === prev.scope ? null : scopeOf(s.snap.domains, s.scope);
  if (scope === null) return;
  if (s.newTask && s.newTask.domain !== scope) leaveNew();
  const open = useTasks.getState().tasks.find((x) => x.id === s.task);
  if (open && open.domain !== scope) leave();
});

/** Opens an automation's page from anywhere (a session's title bar, its message in a conversation, a notification). */
export function openTask(id: string) {
  const listed = () => useTasks.getState().tasks.find((x) => x.id === id);
  const domain = listed()?.domain ?? unscoped(id)?.hub;
  useStore.getState().openTask(id, domain);
  if (listed()) return;
  // One the hub has just made, or that a notification names as the window opens, is on its way here; one deleted since never comes.
  setTimeout(() => {
    const s = useStore.getState();
    if (s.task === id && !listed() && (domain === undefined || isUsable(s.snap, domain))) leave();
  }, ON_ITS_WAY);
}

/** The page a new one is written on, as it was left; from an example it starts over. */
export function startTask(start: NewTask) {
  if (start.example || start.event) dropWritten(formKey(start.domain));
  useStore.getState().startTask(start);
}

/** Away from the page of a new one, to the automation looked at before (in a single column: the list). */
export const leaveNew = () => useStore.setState({ newTask: null, page: "list" });

/** Opens the session of `run` in the drawer; one that is there already keeps its face. One archived long ago is not in the lists: it is read by its id first. */
export function openRun(run: string, session: string) {
  const s = useStore.getState();
  const { snap, openBeside } = s;
  const beside = besideOf(s);
  useTasks.setState({ pressed: { run, session } });
  if (!live || [...snap.sessions, ...snap.archived].some((x) => x.id === session)) return openBeside(session, beside?.id === session ? beside.face : "chat");
  const found = lookUp(live, session).then(() => {
    if (!peerOf(usePeers.getState(), session)) return;
    keep(session);
    useOpsState.getState().expectOpen(session);
  });
  runDetached("task.open_run", found);
}
