import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { useOpsState } from "../data/ops-state";
import { keep, lookUp, peerOf, usePeers } from "../data/peers";
import { unscoped } from "../data/view";
import { besideOf } from "../panes";
import { loadTasks, type Rule, scopeOf, type Task } from "../shared";
import { useStore } from "../store";
import { timed } from "./timed";

/** The one dialog that makes or changes an automation. */
export interface Editing {
  /** The one being changed; null: a new one. */
  readonly id: string | null;
  readonly domain: string;
  /** Which part of its page was pressed: the dialog opens on it. */
  readonly part?: "trigger" | "action";
  /** What a new one starts from, picked among the examples. */
  readonly example?: { readonly name: string; readonly rule: Rule; readonly prompt: string };
}

interface TasksState {
  /** Every domain's, in the order they were made (modules §2). */
  readonly tasks: readonly Task[];
  /** The domains whose tasks are all paused. */
  readonly held: readonly string[];
  readonly editing: Editing | null;
  /** The run pressed last: its session is in the drawer, while that one shows it. */
  readonly pressed: { readonly run: string; readonly session: string } | null;
}

/** The hub's tasks come from data/screens.ts; a browser tab shows the samples. */
const fresh = (): TasksState => {
  const { dataset, lang, snap } = useStore.getState();
  return { tasks: live ? [] : loadTasks(dataset, lang).map((task) => timed(task, snap.now)), held: [], editing: null, pressed: null };
};

export const useTasks = create<TasksState>()(fresh);

if (!live) {
  useStore.subscribe((s, prev) => {
    if (s.dataset !== prev.dataset || s.lang !== prev.lang) useTasks.setState(fresh());
  });
}

// The domain filter hides the open automation: its page gives way to the list (modules §1 “Domain filter”).
useStore.subscribe((s, prev) => {
  const scope = s.scope === prev.scope ? null : scopeOf(s.snap.domains, s.scope);
  if (scope === null || s.task === null) return;
  const open = useTasks.getState().tasks.find((x) => x.id === s.task);
  if (open && open.domain !== scope) useStore.setState({ task: null });
});

/** Opens an automation's page from anywhere (a session's title bar, its message in a conversation, a notification). */
export function openTask(id: string) {
  const task = useTasks.getState().tasks.find((x) => x.id === id);
  // One the hub has just made, or that a notification names as the window opens, is on its way here.
  useStore.getState().openTask(id, task?.domain ?? unscoped(id)?.hub);
}

export const showTaskList = () => useStore.getState().openTask(null);
export const openEditor = (editing: Editing) => useTasks.setState({ editing });
export const closeEditor = () => useTasks.setState({ editing: null });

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
