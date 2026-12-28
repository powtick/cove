// The window reports the session being viewed only to its own domain. Each link gets fresh state.
import { PUSH_ESCALATE_MS } from "@cove/backend/ops";
import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { Activity, type IdleSample, PushTimingSchema } from "../../../shared/presence";
import { currentPane, isShown, type panesOf } from "../panes";
import { call } from "./cove";
import type { HubData, HubDataRuntime } from "./hub";
import { unscoped } from "./view";

interface PresenceState {
  readonly focused: boolean;
  readonly idle_ms: number;
}

export const usePresence = create<PresenceState>()(() => ({ focused: false, idle_ms: 0 }));

type View = Parameters<typeof panesOf>[0];

/** The session the window reports to its hub: the one the keyboard works on, while the window has the focus. */
export function focusedSession(s: View, p: PresenceState): string | null {
  return (p.focused && currentPane(s)?.id) || null;
}

/** Whether the person is looking at session `id`: it is on screen, the window has the focus and they are not away. */
export function lookingAt(s: View, p: PresenceState, id: string, hub?: HubData): boolean {
  if (!p.focused || !isShown(s, id)) return false;
  const key = unscoped(id);
  const threshold = key && hub?.domains[key.hub]?.hello?.constants.push_escalate_ms;
  return p.idle_ms < (threshold || PUSH_ESCALATE_MS);
}

export interface PresenceReporterOptions {
  readonly runtime: Pick<HubDataRuntime, "store" | "link">;
  readonly clock: { now(): number; after(ms: number, fn: () => void): () => void };
}

export class PresenceReporter {
  #sample: IdleSample = { idle_ms: 0, input: false };
  #session: string | null = null;
  readonly #links = new Map<string, { link: number; activity: Activity; view: () => void }>();

  constructor(private readonly options: PresenceReporterOptions) {
    options.runtime.store.subscribe(() => this.#sync());
    this.#sync();
  }

  idle(sample: IdleSample): void {
    this.#sample = sample;
    for (const entry of this.#links.values()) entry.activity.sample(sample);
  }

  view(session: string | null): void {
    this.#session = session;
    for (const entry of this.#links.values()) entry.view();
  }

  #sync(): void {
    const { runtime, clock } = this.options;
    const hub = runtime.store.getState();
    for (const [id, entry] of this.#links) {
      const current = hub.domains[id];
      if (current?.ready && current.state.kind === "connected" && current.state.link === entry.link && current.hello?.modules.includes("push")) continue;
      entry.activity.stop();
      this.#links.delete(id);
    }
    for (const id of hub.order) {
      const entry = hub.domains[id];
      if (this.#links.has(id) || !entry?.ready || entry.state.kind !== "connected" || !entry.hello?.modules.includes("push")) continue;
      const connection = runtime.link(id);
      if (!connection) continue;
      let last: string | null = null;
      let active = false;
      const report = (nextActive?: boolean) => {
        if (nextActive !== undefined) active = nextActive;
        const looked = active && this.#session ? unscoped(this.#session) : null;
        const session = looked?.hub === id ? looked.id : null;
        // Activity already coalesces input at presence_report_interval_ms. Only deduplicate view changes here.
        if (nextActive === undefined && session === last) return;
        last = session;
        runDetached(
          "presence.report",
          call(connection, "presence/report", { active, foreground_session: session }).catch(() => undefined),
        );
      };
      const activity = new Activity(clock, PushTimingSchema.parse(entry.hello.constants), report);
      this.#links.set(id, { link: entry.state.link, activity, view: report });
      activity.sample(this.#sample);
    }
  }
}
