import { type BackgroundState, type BackgroundTask, type Item, jsonEqual, knownItemBody, MAX_ENDED_TASKS, type SessionState, type SubagentInfo } from "@agent-bridge/protocol";

type Task = Omit<BackgroundTask, "id">;
type Index = Pick<SessionState, "background" | "subagents">;

/** Current work and, when available, recently ended tasks in newest-first order. */
export function backgroundOf(tasks: ReadonlyMap<string, Task>, ended?: readonly BackgroundTask[]): BackgroundState | undefined {
  if (tasks.size === 0 && !ended) return undefined;
  const active = [...tasks].map(([id, task]) => ({ id, ...task }));
  return { count: active.filter((task) => task.parent === undefined).length, tasks: active, ...(ended && { ended: ended.slice(0, MAX_ENDED_TASKS) }) };
}

/** Session-local evidence, independent of the current turn and of which items a reader loaded. */
export class BackgroundWork {
  readonly #tasks = new Map<string, Task>();
  readonly #children = new Map<string, SubagentInfo>();
  readonly #launches = new Map<string, string>();
  #ended: BackgroundTask[] = [];
  #snapshot: Index | undefined = {};
  #ordered = false;

  constructor(private readonly options: { incomplete?: boolean; requireOrder?: boolean } = {}) {}

  get dirty(): boolean {
    return !this.#snapshot;
  }

  snapshot(): Index {
    if (!this.#snapshot) {
      const background = backgroundOf(this.#tasks, this.#ended.length ? this.#ended : undefined);
      if (background) {
        if (this.options.incomplete || background.tasks?.some((t) => t.incomplete)) background.incomplete = true;
        if (this.options.requireOrder && this.#tasks.size > 1 && !this.#ordered) background.unordered = true;
      }
      this.#snapshot = { ...(background && { background }), ...(this.#children.size && { subagents: [...this.#children.values()] }) };
    }
    return this.#snapshot;
  }

  /** An ordered native snapshot can correct the arrival order of concurrent launches. */
  order(ids: string[]): void {
    const complete = ids.length === this.#tasks.size && new Set(ids).size === ids.length && ids.every((id) => this.#tasks.has(id));
    if (this.#ordered !== complete) this.#snapshot = undefined;
    this.#ordered = complete;
    if (!complete) return;
    const previous = [...this.#tasks.keys()];
    if (ids.every((id, i) => previous[i] === id)) return;
    for (const id of ids) {
      const task = this.#tasks.get(id)!;
      this.#tasks.delete(id);
      this.#tasks.set(id, task);
    }
    this.#snapshot = undefined;
  }

  /** Only an explicit restart can reopen a completed id. */
  restart(id: string, task: Task): void {
    this.#ended = this.#ended.filter((t) => t.id !== id);
    this.start(id, task);
  }

  task(id: string): Task | undefined {
    return this.#tasks.get(id);
  }

  /** A delivery can follow the native record that ended the task. */
  ended(id: string): BackgroundTask | undefined {
    return this.#ended.find((task) => task.id === id);
  }

  /** A partial observation only adds information. Absence is not evidence of completion. */
  start(id: string, task: Task): void {
    if (this.ended(id)) return;
    const known = this.task(id);
    const next: Task = { status: "running", ...known, ...task };
    if (known && jsonEqual(known, next)) return;
    if (!known) this.#ordered = false;
    this.#tasks.set(id, next);
    this.#snapshot = undefined;
  }

  end(id: string, status: "completed" | "failed" | "cancelled", at: string, detail: Partial<Task> = {}): boolean {
    const task = this.task(id);
    if (!task) return false;
    this.#tasks.delete(id);
    this.#ended.unshift({ ...task, ...detail, id, status, ended_at: at, stoppable: false });
    this.#ended.sort((a, b) => Date.parse(b.ended_at!) - Date.parse(a.ended_at!));
    if (this.#ended.length > MAX_ENDED_TASKS) this.#ended.pop();
    this.#snapshot = undefined;
    return true;
  }

  /** Native cancellation evidence may arrive after the failed command result. */
  confirmCancellation(id: string): void {
    const index = this.#ended.findIndex((t) => t.id === id && t.status === "failed");
    if (index < 0) return;
    this.#ended[index] = { ...this.#ended[index]!, status: "cancelled" };
    this.#snapshot = undefined;
  }

  child(id: string): SubagentInfo | undefined {
    return this.#children.get(id);
  }

  observe(item: Item): void {
    if (item.actor.kind !== "subagent" && (item.body.type !== "tool_call" || !("subagent" in item.body))) return;
    const body = item.body.type === "tool_call" ? knownItemBody(item.body) : undefined;
    const parent = item.actor.kind === "subagent" ? item.actor.id : undefined;
    if (parent) {
      const owner = this.child(parent);
      const at = body?.type === "tool_call" ? (body.ended_at ?? item.created_at) : item.created_at;
      if (owner && !owner.ended_at && (!owner.last_activity_at || Date.parse(owner.last_activity_at) <= Date.parse(at))) {
        this.#children.set(parent, { ...owner, last_activity_at: at, ...(body?.type === "tool_call" && { current_step: body.title }) });
        this.#snapshot = undefined;
      }
    }
    if (body?.type !== "tool_call" || !body.subagent?.id) return;
    const child = body.subagent;
    const prior = this.child(child.id);
    const known = prior?.ended_at && child.status === "running" ? undefined : prior;
    const depth = parent ? this.child(parent)?.depth : 0;
    const next: SubagentInfo = {
      started_at: body.started_at ?? item.created_at,
      last_activity_at: child.started_at ?? body.started_at ?? item.created_at,
      ...known,
      ...child,
      ...(child.ended_at && { last_activity_at: child.ended_at }),
      ...(parent && { parent }),
      ...(depth !== undefined && { depth: depth + 1 }),
    };
    this.#launches.set(child.id, item.id);
    if (known && jsonEqual(known, next)) return;
    this.#children.set(child.id, next);
    this.#snapshot = undefined;
  }

  drop(items: ReadonlyMap<string, Item>): void {
    for (const [id, launch] of this.#launches)
      if (!items.has(launch)) {
        this.#launches.delete(id);
        this.#children.delete(id);
      }
    for (const [id, t] of this.#tasks) if (t.tool_call && !items.has(t.tool_call)) this.#tasks.delete(id);
    this.#ended = this.#ended.filter((t) => !t.tool_call || items.has(t.tool_call));
    this.#snapshot = undefined;
  }
}
