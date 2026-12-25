import { cancelRun, duplicateTask, runTask, saveTask, type Task } from "../shared";
import { useStore } from "../store";
import type { TaskActions } from "./actions";
import { openTask, showTaskList, useTasks } from "./store";
import { timed } from "./timed";

/** The preview's own hub: the same actions over the samples (design/fixtures/schedule.js). */

const change = (id: string, to: Partial<Task>) => {
  const { now } = useStore.getState().snap;
  useTasks.setState((s) => ({ tasks: s.tasks.map((x) => (x.id === id ? timed({ ...x, ...to }, now) : x)) }));
};

const newId = () => {
  const taken = new Set(useTasks.getState().tasks.map((x) => x.id));
  let n = taken.size + 1;
  while (taken.has(`t${n}`)) n += 1;
  return `t${n}`;
};

let runs = 0;

export const sampleActions: TaskActions = {
  run: (id) => {
    runs += 1;
    const { snap } = useStore.getState();
    const next = runTask(snap, [...useTasks.getState().tasks], id, `${id}-now${runs}`);
    if (next.snap !== snap) useStore.setState({ snap: next.snap });
    useTasks.setState({ tasks: next.tasks });
  },
  pause: (id, paused) => change(id, { paused }),
  hold: (domain, held) => useTasks.setState((s) => ({ held: held ? [...s.held, domain] : s.held.filter((x) => x !== domain) })),
  cancel: (_task, run) => useTasks.setState((s) => ({ tasks: cancelRun([...s.tasks], run) })),
  duplicate: (id) => {
    const copy = newId();
    useTasks.setState((s) => ({ tasks: duplicateTask([...s.tasks], id, copy) }));
    change(copy, {});
    openTask(copy);
  },
  remove: (id) => {
    useTasks.setState((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) }));
    if (useStore.getState().task === id) showTaskList();
  },
  see: (id) => change(id, { failed: false }),
  save: ({ was, domain, files, ...set }) => {
    const id = was?.id ?? newId();
    const before = was ?? { paused: false, runs: [], queued: 0 };
    const action = { ...set.action, attachments: files.map((f) => ({ name: f.name })) };
    useTasks.setState((s) => ({ tasks: saveTask([...s.tasks], { ...before, ...set, action, id, domain }) }));
    change(id, {});
    return Promise.resolve(true);
  },
};
