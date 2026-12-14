// One reader per open task detail. A cursor belongs to this epoch and, for output, to one tool revision.
import { createStore } from "zustand/vanilla";
import type { Entry, Work } from "../background/state";
import { call, PAGE_LIMIT, type Requester } from "./cove";
import { CoveError } from "./link";

export type Line = { text: string; at?: string | undefined };
interface Page {
  lines: readonly Line[];
  next: string | undefined;
  loading: false | "head" | "older";
  error: { code: string; after: string | undefined } | undefined;
  prepended: number;
}
const empty: Page = { lines: [], next: undefined, loading: false, error: undefined, prepended: 0 };

/** A tool can change even when the last line is identical. An event may arrive before its counter. */
export function detailRevision(work: Work, item: Entry) {
  const source = work.items.findLast((i) => (item.group === "monitor" ? i.body.type === "background_event" && "task" in i.body && i.body.task === item.id : i.id === item.tool_call));
  return JSON.stringify([source?.id, source?.rev, item.events, item.last_event_at, item.last_event_text, item.last_line, item.status, work.readOnly]);
}

type Resolver = () => { link: Requester; id: string };

export class BackgroundPages {
  readonly store = createStore<Page>()(() => empty);
  readonly #resolve: Resolver | undefined;
  readonly #task: string;
  readonly #monitor: boolean;
  #generation = 0;
  #follow = true;
  #dirty = false;

  constructor(resolve: Resolver | undefined, task: string, monitor: boolean) {
    this.#resolve = resolve;
    this.#task = task;
    this.#monitor = monitor;
  }

  close() {
    this.#generation++;
  }

  refresh() {
    if (this.#follow) return this.#read();
    this.#dirty = true;
  }

  follow = (atEnd: boolean) => {
    this.#follow = atEnd;
    const { loading, lines } = this.store.getState();
    if (!atEnd && loading === "head" && lines.length) {
      this.#generation++;
      this.#dirty = true;
      this.store.setState({ loading: false });
    }
    if (atEnd && this.#dirty) return this.#read();
  };

  older() {
    const { next, loading, error } = this.store.getState();
    if (!loading && !error && next !== undefined) return this.#read(next);
  }

  retry() {
    const { error, loading } = this.store.getState();
    if (error && !loading) return this.#read(error.after);
  }

  async #read(after?: string) {
    if (!this.#resolve) return;
    const generation = ++this.#generation;
    if (after === undefined) this.#dirty = false;
    this.store.setState({ loading: after === undefined ? "head" : "older", error: undefined });
    try {
      const { link, id } = this.#resolve();
      const params = { session: id, task: this.#task, limit: PAGE_LIMIT, ...(after === undefined ? {} : { after }) };
      const page = this.#monitor ? await call(link, "session/monitor_events", params) : await call(link, "session/task_output", params);
      if (generation !== this.#generation) return;
      const lines = page.items.map((i) => (typeof i === "string" ? { text: i } : i)).reverse();
      this.store.setState((s) => ({
        lines: after === undefined ? lines : [...lines, ...s.lines],
        next: page.next,
        loading: false,
        prepended: after === undefined ? 0 : s.prepended + lines.length,
      }));
    } catch (error) {
      if (generation !== this.#generation) return;
      const code = error instanceof CoveError ? error.name : "internal";
      if (after !== undefined && code === "invalid_params") {
        this.store.setState(empty);
        await this.#read();
        return;
      }
      this.store.setState({ loading: false, error: { code, after } });
    }
  }
}
