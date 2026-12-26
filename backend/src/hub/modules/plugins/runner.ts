// One plugin's process: started, watched and started again (docs/architecture/plugins.md §2). It knows nothing of the
// database; what the plugin sends goes to `RunnerEvents`, and what it should run with is handed in on every start.
import type { JsonObject } from "@agent-bridge/protocol";

import type { ChildProcess, ChildSpec, SpawnChild } from "../../../platform/child.js";
import type { Scheduler, TimerHandle } from "../../../platform/clock.js";
import {
  PLUGIN_CALL_TIMEOUT_MS,
  PLUGIN_FAILURES_SHOWN,
  PLUGIN_PING_INTERVAL_MS,
  PLUGIN_PINGS_MISSED_MAX,
  PLUGIN_RESTART_INITIAL_MS,
  PLUGIN_RESTART_MAX_MS,
  PLUGIN_STABLE_MS,
  PLUGIN_START_TIMEOUT_MS,
  PLUGIN_STOP_GRACE_MS,
} from "../../../shared/constants.js";
import type { PluginLog } from "./log.js";
import { Rpc, type RpcAnswer, type RpcReply } from "./rpc.js";

/** What to run and what to tell it. */
export interface RunSpec {
  readonly child: ChildSpec;
  readonly initialize: JsonObject;
  /** Where to go on receiving; absent while it may not receive yet (no account, a setting missing). */
  readonly events?: { readonly cursor: string | null };
}

export interface RunnerEvents {
  request(method: string, params: JsonObject): Promise<RpcAnswer>;
  notification(method: string, params: JsonObject): void;
  /** `phase`, `failure` or `problem` changed. */
  changed(): void;
}

export type RunnerPhase = "stopped" | "starting" | "ready" | "waiting";
export type Started = { readonly ok: true } | { readonly ok: false; readonly reason: string };

interface Run {
  readonly child: ChildProcess;
  readonly rpc: Rpc;
  readonly exited: Promise<void>;
  readonly timers: TimerHandle[];
}

export class PluginRunner {
  readonly #spawn: SpawnChild;
  readonly #scheduler: Scheduler;
  readonly #events: RunnerEvents;
  readonly #log: PluginLog;
  #spec: RunSpec | undefined;
  #run: Run | undefined;
  #phase: RunnerPhase = "stopped";
  #failures = 0;
  #reason: string | undefined;
  #problem: string | undefined;
  #again: TimerHandle | undefined;
  /** Counts what it was told to do: only the last one counts. */
  #orders = 0;

  constructor(deps: { readonly spawn: SpawnChild; readonly scheduler: Scheduler; readonly events: RunnerEvents; readonly log: PluginLog }) {
    this.#spawn = deps.spawn;
    this.#scheduler = deps.scheduler;
    this.#events = deps.events;
    this.#log = deps.log;
  }

  get phase(): RunnerPhase {
    return this.#phase;
  }

  /** Why it does not start, once it failed often enough to be worth telling. */
  get failure(): string | undefined {
    return this.#failures >= PLUGIN_FAILURES_SHOWN ? this.#reason : undefined;
  }

  /** What the plugin itself says is wrong, while it runs. */
  get problem(): string | undefined {
    return this.#problem;
  }

  set problem(problem: string | undefined) {
    if (this.#problem === problem) return;
    this.#problem = problem;
    this.#events.changed();
  }

  /** Runs `spec` instead of whatever ran before, and tells how the first attempt went. Later attempts go on by themselves. */
  async start(spec: RunSpec): Promise<Started> {
    const order = ++this.#orders;
    await this.#halt();
    if (order !== this.#orders) return { ok: false, reason: "the plugin was stopped" };
    this.#spec = spec;
    return this.#attempt(spec);
  }

  async stop(): Promise<void> {
    this.#orders += 1;
    await this.#halt();
  }

  async #halt(): Promise<void> {
    this.#spec = undefined;
    this.#again?.cancel();
    this.#again = undefined;
    this.#problem = undefined;
    this.#reason = undefined;
    this.#failures = 0;
    const run = this.#run;
    this.#set("stopped");
    if (run !== undefined) await this.#end(run, "the plugin was stopped");
  }

  call(method: string, params: JsonObject, timeoutMs = PLUGIN_CALL_TIMEOUT_MS): Promise<RpcReply> {
    const run = this.#run;
    if (run === undefined || this.#phase !== "ready") return Promise.resolve({ ok: false, reason: "closed", message: "the plugin is not running" });
    return run.rpc.call(method, params, timeoutMs);
  }

  notify(method: string, params: JsonObject): void {
    if (this.#phase === "ready") this.#run?.rpc.notify(method, params);
  }

  async #attempt(spec: RunSpec): Promise<Started> {
    this.#set("starting");
    const run = this.#launch(spec);
    if (typeof run === "string") return this.#failed(spec, run);
    this.#run = run;
    const greeted = await run.rpc.call("initialize", spec.initialize, PLUGIN_START_TIMEOUT_MS);
    if (this.#run !== run) return { ok: false, reason: "the plugin was stopped" };
    if (!greeted.ok) return this.#broke(run, greeted.reason === "timeout" ? "it did not answer within 30 seconds" : greeted.message);
    if (spec.events !== undefined) {
      const listening = await run.rpc.call("events/start", { cursor: spec.events.cursor }, PLUGIN_CALL_TIMEOUT_MS);
      if (this.#run !== run) return { ok: false, reason: "the plugin was stopped" };
      if (!listening.ok && listening.reason !== "unsupported") return this.#broke(run, listening.message);
    }
    this.#set("ready");
    this.#watch(run);
    return { ok: true };
  }

  #launch(spec: RunSpec): Run | string {
    const exited = Promise.withResolvers<void>();
    let child: ChildProcess | undefined;
    const rpc = new Rpc(
      {
        send: (line) => child?.send(line),
        request: (method, params) => this.#events.request(method, params),
        notification: (method, params) => this.#events.notification(method, params),
        noise: (line) => this.#log.write(line),
      },
      this.#scheduler,
    );
    try {
      child = this.#spawn(spec.child, {
        line: (line) => rpc.receive(line),
        error: (line) => this.#log.write(line),
        exit: (code) => {
          exited.resolve();
          rpc.close(`it ended with code ${code}`);
          // While it starts, the answer to `initialize` tells; later nobody is waiting.
          if (this.#run !== undefined && this.#run.rpc === rpc && this.#phase === "ready") this.#broke(this.#run, `it ended with code ${code}`);
        },
      });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return { child, rpc, exited: exited.promise, timers: [] };
  }

  /** Pings, and forgets earlier failures once it stayed up. */
  #watch(run: Run): void {
    let missed = 0;
    run.timers.push(
      this.#scheduler.scheduleOnce(() => {
        this.#failures = 0;
      }, PLUGIN_STABLE_MS),
      this.#scheduler.scheduleEvery(() => {
        run.rpc
          .call("ping", {}, PLUGIN_PING_INTERVAL_MS)
          .then((reply) => {
            // Any answer shows that it lives, a refusal too.
            missed = !reply.ok && reply.reason === "timeout" ? missed + 1 : 0;
            if (missed >= PLUGIN_PINGS_MISSED_MAX && this.#run === run) this.#broke(run, "it stopped answering");
          })
          .catch(() => undefined);
      }, PLUGIN_PING_INTERVAL_MS),
    );
  }

  #broke(run: Run, reason: string): Started {
    const spec = this.#spec;
    this.#end(run, reason).catch(() => undefined);
    return spec === undefined ? { ok: false, reason } : this.#failed(spec, reason);
  }

  #failed(spec: RunSpec, reason: string): Started {
    this.#failures += 1;
    this.#reason = this.#log.mask(reason);
    this.#problem = undefined;
    this.#log.write(`Cove: ${reason}`);
    const delay = Math.min(PLUGIN_RESTART_INITIAL_MS * 2 ** (this.#failures - 1), PLUGIN_RESTART_MAX_MS);
    this.#again = this.#scheduler.scheduleOnce(() => {
      if (this.#spec === spec) this.#attempt(spec).catch(() => undefined);
    }, delay);
    this.#set("waiting");
    return { ok: false, reason: this.#reason };
  }

  /** Asks it to end by closing its input and with a signal, then ends it. */
  async #end(run: Run, reason: string): Promise<void> {
    if (this.#run === run) this.#run = undefined;
    for (const timer of run.timers) timer.cancel();
    run.rpc.close(reason);
    run.child.end();
    run.child.kill("SIGTERM");
    const force = this.#scheduler.scheduleOnce(() => run.child.kill("SIGKILL"), PLUGIN_STOP_GRACE_MS);
    await run.exited;
    force.cancel();
  }

  #set(phase: RunnerPhase): void {
    if (this.#phase === phase) return;
    this.#phase = phase;
    this.#events.changed();
  }
}
