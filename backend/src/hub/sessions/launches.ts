// Launches in flight (docs/architecture/boundary.md “Creating a session”): before the hub asks the aggregator to start a session
// (create, resume, fork, the resume after a service switch), it notes the `launch_id` it stamps into
// `launch.ext._cove.launch`, with the node it goes to, the working directory, the service and the attachments of the
// first input. Bridge sends `launch` before the startup result, and the hub hasn't written the new `sessions` row
// yet, so the node's `launch_params` and its attachment downloads are checked against this note. The caller drops it
// once the `sessions` row and `file_uses` are written; one never dropped (the answer was lost) goes after
// `LAUNCH_IN_FLIGHT_TTL_MS`. In memory only: after a hub restart the `sessions` row is what counts. Pure.

import type { Clock } from "../../shared/clock.js";
import { LAUNCH_IN_FLIGHT_TTL_MS } from "../../shared/constants.js";
import type { TopicIntent } from "../topics/started.js";

export interface Launch {
  /** The id stamped into `launch.ext._cove.launch`. */
  readonly id: string;
  readonly topic?: TopicIntent | undefined;
  /** The node's device. */
  readonly device: string;
  /** The session being started, when it already has an id (resume); absent for create and fork until they answer. */
  readonly session?: string | undefined;
  /** Working directory relative to the workspace. */
  readonly subdir: string | null;
  /** Project registration protected until the new or reopened session is recorded. */
  readonly workspace?: string | undefined;
  /** The selected worktree ID, or the workspace ID when resuming in a plain directory. */
  readonly worktree?: string | undefined;
  /** The registered provider for this launch, or null for the agent's own subscription. */
  readonly service: string | null;
  /** The ABP adapter that will use these launch parameters. */
  readonly agent?: string | undefined;
  /** Raw model name selected for this launch. */
  readonly model?: string | undefined;
  readonly model_id?: string | undefined;
  readonly effort?: string | undefined;
  /** Attachments of the first input. */
  readonly refs: readonly string[];
}

export class InFlightLaunches {
  readonly #clock: Clock;
  readonly #byId = new Map<string, { readonly launch: Launch; readonly expiresAtMs: number; onBind?: () => void }>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  add(launch: Launch): void {
    this.#sweep();
    if (this.#byId.has(launch.id)) return;
    this.#byId.set(launch.id, { launch, expiresAtMs: this.#clock.now().getTime() + LAUNCH_IN_FLIGHT_TTL_MS });
  }

  forSession(device: string, session: string) {
    this.#sweep();
    for (const { launch } of this.#byId.values()) if (launch.session === session && launch.device === device) return launch;
    return undefined;
  }

  remove(id: string): void {
    this.#byId.delete(id);
  }

  find(id: string): Launch | undefined {
    this.#sweep();
    return this.#byId.get(id)?.launch;
  }

  pendingIn(device: string, workspace: string): number {
    this.#sweep();
    let count = 0;
    for (const { launch } of this.#byId.values()) if (launch.device === device && launch.workspace === workspace) count++;
    return count;
  }

  /** A create call can observe the node asking for launch parameters until the call settles. */
  onBind(id: string, report: () => void): () => void {
    const entry = this.#byId.get(id);
    if (entry) entry.onBind = report;
    return () => {
      if (entry) delete entry.onBind;
    };
  }

  /** Create and fork get a session id from Bridge. Bind it on first use, never across devices or sessions. */
  bind(id: string, device: string, session: string): boolean {
    this.#sweep();
    const entry = this.#byId.get(id);
    if (entry === undefined || entry.launch.device !== device) return false;
    if (entry.launch.session !== undefined) return entry.launch.session === session;
    this.#byId.set(id, { expiresAtMs: entry.expiresAtMs, launch: { ...entry.launch, session } });
    entry.onBind?.();
    return true;
  }

  /** Whether a launch in flight to this node carries the attachment (`GET /node/files/{ref}`). */
  carries(device: string, ref: string): boolean {
    this.#sweep();
    for (const { launch } of this.#byId.values()) if (launch.device === device && launch.refs.includes(ref)) return true;
    return false;
  }

  #sweep(): void {
    const now = this.#clock.now().getTime();
    for (const [id, entry] of this.#byId) if (entry.expiresAtMs <= now) this.#byId.delete(id);
  }
}
