// Supervise one worker, forwarding shutdown and enforcing the trial's startup deadline.
import { type ChildProcess, spawn } from "node:child_process";
import * as z from "zod";
import { HUB_UPDATE_HEALTH_MS, HUB_UPDATE_PREPARATION_MS } from "../shared/constants.js";
import type { Scheduler, TimerHandle } from "./clock.js";

const Phase = z.enum(["preparing", "prepared"]);
export type WorkerPhase = z.infer<typeof Phase>;
const WorkerMessage = z.union([z.strictObject({ phase: Phase }), z.strictObject({ ready: z.string() })]);
const Accepted = z.object({ accepted: z.literal(true) });

export function reportWorkerPhase(phase: WorkerPhase): void {
  if (!process.send) throw new Error("hub worker requires its launcher");
  process.send({ phase });
}

/** The worker is already listening with its database and admin endpoint initialized. Wait for promotion before releasing nodes. */
export function confirmWorkerVersion(version: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error("hub worker requires its launcher"));
    process.once("disconnect", () => reject(new Error("hub launcher disconnected")));
    process.once("message", (message) => (Accepted.safeParse(message).success ? resolve() : reject(new Error("hub trial was refused"))));
    process.send({ ready: version });
  });
}

/** A trial gets one preparation window. Repeated or out-of-order messages must not extend it. */
function watchStartup(child: ChildProcess, expected: string | undefined, scheduler: Scheduler) {
  const ready = Promise.withResolvers<boolean>();
  let phase: "starting" | WorkerPhase = "starting";
  let timer: TimerHandle | undefined;

  function finish(healthy: boolean) {
    child.off("message", onMessage);
    timer?.cancel();
    ready.resolve(healthy);
  }

  function arm(delay: number) {
    timer?.cancel();
    timer = scheduler.scheduleOnce(() => finish(false), delay);
  }

  function onMessage(message: unknown) {
    const result = WorkerMessage.safeParse(message);
    if (!result.success) return finish(false);
    const data = result.data;
    if ("ready" in data) return finish(phase !== "preparing" && (expected === undefined || data.ready === expected));
    if (expected === undefined) return finish(false);
    if (phase === "starting" && data.phase === "preparing") {
      phase = data.phase;
      arm(HUB_UPDATE_PREPARATION_MS);
    } else if (phase === "preparing" && data.phase === "prepared") {
      phase = data.phase;
      arm(HUB_UPDATE_HEALTH_MS);
    } else finish(false);
  }

  child.on("message", onMessage);
  if (expected !== undefined) arm(HUB_UPDATE_HEALTH_MS);
  return { ready: ready.promise, cancel: () => finish(false) };
}

export function launchHubWorker(argv: readonly string[], args: readonly string[], trial: { expected?: string; confirm?: () => Promise<void> }, signal: AbortSignal, scheduler: Scheduler) {
  const program = argv[0];
  if (!program) throw new Error("no hub executable");
  const child = spawn(program, [...argv.slice(1), "hub", trial.expected === undefined ? "serve" : "trial", ...args], { stdio: ["inherit", "inherit", "inherit", "ipc"], serialization: "json" });
  const exited = new Promise<number>((resolve) => {
    child.once("error", () => resolve(1));
    child.once("exit", (code) => resolve(code ?? 1));
  });
  const startup = watchStartup(child, trial.expected, scheduler);
  const stop = () => {
    child.kill("SIGTERM");
    startup.cancel();
  };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return (async () => {
    let healthy = false;
    try {
      const started = await Promise.race([startup.ready, exited.then(() => false)]);
      if (started && !signal.aborted && child.connected) {
        try {
          await trial.confirm?.();
          child.send({ accepted: true }, (error) => {
            if (error) child.kill("SIGKILL");
          });
          healthy = true;
        } catch {
          child.kill("SIGKILL");
        }
      } else if (!signal.aborted) child.kill("SIGKILL");
      return { code: await exited, healthy };
    } finally {
      startup.cancel();
      signal.removeEventListener("abort", stop);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  })();
}
