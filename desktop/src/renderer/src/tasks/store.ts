import { create } from "zustand";
import { live } from "../data/live";
import { type Actor, deleteTask, duplicateTask, loadTasks, makeT, runTask, STRINGS, saveTask, scopeOf, setPaused, type Task } from "../shared";
import { useStore } from "../store";

/** Who this window acts as when it changes a task (the operations record writes the same). */
export const ME: Actor = { kind: "you", device: "MacBook Pro" };

interface TasksState {
  tasks: Task[];
  /** The task in the detail column. */
  selected: string | null;
  /** Narrower than wide: the list, or the task's page. */
  view: "list" | "task";
  /** The form: editing a task, or a new one (`id: null`). */
  form: { id: string | null } | null;
  /** Per task, the start of the last run its page has shown: a failure after it lights the rail's red dot. */
  seen: Record<string, string>;
  select(id: string | null): void;
  /** The task's page is on screen: its last run counts as seen. */
  markSeen(id: string): void;
  back(): void;
  newTask(): void;
  edit(id: string): void;
  closeForm(): void;
  save(task: Task): void;
  setPaused(id: string, paused: boolean): void;
  duplicate(id: string): void;
  remove(id: string): void;
  run(id: string): void;
}

const fresh = () => {
  const { dataset, lang, domain, snap, scope: chosen } = useStore.getState();
  // Scheduled tasks come with M3; until then the App has none (the samples are for the preview).
  const tasks = live ? [] : loadTasks(dataset, lang);
  const scope = scopeOf(snap.domains, chosen);
  const first = scope ? tasks.find((x) => x.domain === scope) : (tasks.find((x) => x.domain === domain) ?? tasks[0]);
  return { tasks, selected: first?.id ?? null, view: "list" as const, form: null, seen: {} };
};

export const useTasks = create<TasksState>()((set, get) => ({
  ...fresh(),
  // A task of another domain: the window works in that domain from then on (a new task goes there).
  select: (selected) => {
    const domain = get().tasks.find((x) => x.id === selected)?.domain;
    if (domain) useStore.getState().setDomain(domain);
    set({ selected, view: selected ? "task" : "list", form: null });
  },
  markSeen: (id) =>
    set((s) => {
      const at = s.tasks.find((x) => x.id === id)?.runs[0]?.at;
      return at && s.seen[id] !== at ? { seen: { ...s.seen, [id]: at } } : s;
    }),
  back: () => set((s) => (s.form ? { form: null } : { view: "list" })),
  newTask: () => set({ form: { id: null }, view: "task" }),
  edit: (id) => set({ form: { id }, selected: id, view: "task" }),
  closeForm: () => set({ form: null }),
  save: (task) => {
    const now = useStore.getState().snap.now;
    set((s) => ({ tasks: saveTask(s.tasks, task, ME, now), selected: task.id, form: null }));
  },
  setPaused: (id, paused) => set((s) => ({ tasks: setPaused(s.tasks, id, paused, ME, useStore.getState().snap.now) })),
  duplicate: (id) => {
    const s = get();
    const src = s.tasks.find((x) => x.id === id);
    if (!src) return;
    const taken = new Set(s.tasks.map((x) => x.id));
    let n = s.tasks.length + 1;
    while (taken.has(`t${n}`)) n += 1;
    const name = STRINGS[useStore.getState().lang].tasks.copyName.replace("{name}", src.name);
    set({ tasks: duplicateTask(s.tasks, id, `t${n}`, name, ME, useStore.getState().snap.now), selected: `t${n}` });
  },
  // The one after it in the same domain's list takes its place (else the one before).
  remove: (id) =>
    set((s) => {
      const domain = s.tasks.find((x) => x.id === id)?.domain;
      const mine = s.tasks.filter((x) => x.domain === domain);
      const i = mine.findIndex((x) => x.id === id);
      const left = mine.filter((x) => x.id !== id);
      return { tasks: deleteTask(s.tasks, id), selected: left[Math.min(i, left.length - 1)]?.id ?? null, view: "list" };
    }),
  // Run Now: a new session on the task's machine, or the message into its session. Skipped if the last run is still going.
  run: (id) => {
    const s = get();
    const task = s.tasks.find((x) => x.id === id);
    if (!task) return;
    const main = useStore.getState();
    const result = runTask(main.snap, s.tasks, task, makeT(STRINGS[main.lang]));
    if (result.snap !== main.snap) useStore.setState({ snap: result.snap });
    set({ tasks: result.tasks });
  },
}));

// The domain filter hides the open task: the first task it leaves takes its place, back at the list in one column.
useStore.subscribe((s, prev) => {
  if (s.scope === prev.scope) return;
  const scope = scopeOf(s.snap.domains, s.scope);
  const { tasks, selected } = useTasks.getState();
  const shown = scope === null ? tasks : tasks.filter((x) => x.domain === scope);
  if (!shown.some((x) => x.id === selected)) useTasks.setState({ selected: shown[0]?.id ?? null, view: "list" });
});

// A new dataset or language reloads the sample; the same sample in another language keeps what was seen.
useStore.subscribe((s, prev) => {
  if (!live && (s.dataset !== prev.dataset || s.lang !== prev.lang)) useTasks.setState({ ...fresh(), seen: s.dataset === prev.dataset ? useTasks.getState().seen : {} });
});

/** Opens a task's page from anywhere (a session's title bar, a task's message in a conversation). */
export function openTask(id: string) {
  useStore.getState().setModule("tasks");
  useTasks.getState().select(id);
}
