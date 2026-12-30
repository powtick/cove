// `cove hub [run]`: runs the hub until it is told to stop (docs/architecture/deployment.md). The other `cove hub …`
// commands talk to a running hub over its admin socket. The environment is read by the entry point and handed in;
// the real machine is put together here from `platform/`.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { importApnsKey } from "../../platform/apns-key.js";
import { spawnChild } from "../../platform/child.js";
import { type Scheduler, systemScheduler } from "../../platform/clock.js";
import { newId, randomBytes, spkiFingerprint } from "../../platform/crypto.js";
import { openDatabase } from "../../platform/db.js";
import { dirWritable } from "../../platform/fs.js";
import { getWithoutRedirect } from "../../platform/http.js";
import { listenHub } from "../../platform/hub-server.js";
import { confirmWorkerVersion, launchHubWorker, reportWorkerPhase } from "../../platform/hub-worker.js";
import { networkHosts } from "../../platform/network.js";
import { createBunCommandRunner } from "../../platform/process.js";
import { listenUnixRpc } from "../../platform/unix-rpc.js";
import { SYSTEM_CLOCK } from "../../shared/clock.js";
import { UPDATE_RESTART_EXIT } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { createLogger } from "../../shared/log.js";
import { ADMIN_USAGE, type AdminCliControl, runHubAdminCommand } from "../admin/cli.js";
import { hubExecutable } from "../updates/activation.js";
import { type HubConfigValues, parseConfigFile, resolveHubConfig } from "./config.js";
import { hubPaths } from "./layout.js";
import { migrateBesideHub } from "./migrate.js";
import { type HubMachine, StartError, startHub } from "./start.js";

/** What the entry point read from the environment for the hub. */
export interface HubEnv {
  readonly home: string;
  /** `COVE_HUB_DIR`. */
  readonly dataDir?: string | undefined;
  readonly nodeDir?: string | undefined;
  /** `COVE_HUB_LISTEN`, `COVE_HUB_ADDRS` (comma-separated), `COVE_DATABASE_URL`. */
  readonly values: HubConfigValues;
  readonly install?: "docker" | "direct" | undefined;
  readonly inherited: Readonly<Record<string, string>>;
}

export interface HubRunControl extends AdminCliControl {
  /** Resolves when the process is asked to stop (SIGINT, SIGTERM). */
  readonly stopRequested: Promise<void>;
  readonly self?: readonly string[];
}

const USAGE =
  "usage: cove hub [run] [--data <dir>] [--listen <host:port>] [--lan-addr <host:port> [--relay-addr <host:port>] | --addr <host:port|auto> ...] [--database-url <url>] [--module <name>]...\n";

/** Runs the daemon or one command on its private admin socket. */
export async function runHubCommand(args: readonly string[], env: HubEnv, control: HubRunControl): Promise<number> {
  const dataDefault = env.dataDir ?? join(env.home, ".cove", "hub");
  if (args[0] === "--help" || args[0] === "-h") {
    control.out(USAGE + ADMIN_USAGE + "\n");
    return 0;
  }
  if (args[0] === "apns") return importKeyCommand(args.slice(1), dataDefault, control);
  if (args[0] === "migrate") return migrateCommand(args.slice(1), env, control);
  const worker = args[0] === "serve" || args[0] === "trial";
  if (args[0] !== undefined && args[0] !== "run" && !worker && !args[0].startsWith("-")) {
    return runHubAdminCommand(args, { dataDir: dataDefault, nodeDir: env.nodeDir ?? join(env.home, ".cove", "node"), inherited: env.inherited }, control);
  }
  const parsed = parseHubRunArgs(args);
  if (!parsed.ok) {
    control.out(`cove hub: ${parsed.error}\n${USAGE}`);
    return 2;
  }
  const dataDir = parsed.dataDir ?? dataDefault;
  if (!worker && control.self) return superviseHub(dataDir, control.self, args[0] === "run" ? args.slice(1) : args, control.stopRequested, systemScheduler);
  return serve(dataDir, parsed.values, env, control, args[0]);
}

export async function superviseHub(dataDir: string, self: readonly string[], args: readonly string[], stopRequested: Promise<void>, scheduler: Scheduler): Promise<number> {
  const lock = await listenUnixRpc(join(dataDir, "launcher.sock"), async () => ({}));
  const stop = new AbortController();
  runDetached(
    "hub_launcher_stop",
    stopRequested.then(() => stop.abort()),
  );
  try {
    while (!stop.signal.aborted) {
      const executable = await hubExecutable(hubPaths(dataDir).bin, self);
      const child = await launchHubWorker(executable.argv, args, executable, stop.signal, scheduler);
      if (stop.signal.aborted) return 0;
      if ("reject" in executable && !child.healthy) await executable.reject?.();
      else if (child.code !== UPDATE_RESTART_EXIT) return child.code;
    }
    return 0;
  } finally {
    await lock.stop();
  }
}

async function readConfig(dataDir: string, values: HubConfigValues, env: HubEnv) {
  const file = parseConfigFile(await readFile(hubPaths(dataDir).config, "utf8").catch(() => undefined));
  return file.ok ? resolveHubConfig([values, env.values, file.file]) : file;
}

/** Internal: only the hub before an update runs it. See `migrate.ts` for what the two agree on. */
async function migrateCommand(args: readonly string[], env: HubEnv, control: HubRunControl): Promise<number> {
  const [data, dataDir, flag, readable] = args;
  if (args.length !== 4 || data !== "--data" || !dataDir || flag !== "--readable" || !/^\d+$/.test(readable ?? "")) return 2;
  const config = await readConfig(dataDir, {}, env);
  const report = config.ok
    ? await migrateBesideHub({ paths: hubPaths(dataDir), databaseUrl: config.config.database_url, version: control.version, readable: Number(readable), env: env.inherited }, realMachine())
    : { ok: false as const, error: "invalid_config" };
  control.out(`${JSON.stringify(report)}\n`);
  return report.ok ? 0 : 1;
}

async function serve(dataDir: string, values: HubConfigValues, env: HubEnv, control: HubRunControl, role: string | undefined): Promise<number> {
  const config = await readConfig(dataDir, values, env);
  if (!config.ok) {
    control.out(`cove hub: ${config.error}\n`);
    return 1;
  }
  const log = createLogger({ now: () => SYSTEM_CLOCK.now().getTime(), write: (line) => control.out(`${line}\n`) });
  const restart = Promise.withResolvers<number>();
  let running: Awaited<ReturnType<typeof startHub>>;
  try {
    running = await startHub(
      {
        dataDir,
        config: config.config,
        version: control.version,
        install: env.install ?? "direct",
        env: env.inherited,
        log,
        restartHub: () => restart.resolve(UPDATE_RESTART_EXIT),
        ...((role === "serve" || role === "trial") && { confirmHealthy: confirmWorkerVersion }),
        ...(role === "trial" && { trial: true, reportPreparation: reportWorkerPhase }),
      },
      realMachine(),
    );
  } catch (cause) {
    const refusal = cause instanceof StartError ? cause.refusal.error : undefined;
    const error = refusal ?? (cause instanceof Error ? cause.message : String(cause));
    const fields = refusal === "schema_too_new" ? { error, action: "upgrade_hub" } : { error };
    log.error("hub_start_failed", fields);
    return 1;
  }
  log.info("hub_started", { hub: running.hub.id, version: running.hub.version, port: running.port, addrs: running.hub.addrs, fingerprint: running.hub.fingerprint, data: dataDir });
  const code = await Promise.race([control.stopRequested.then(() => 0), restart.promise]);
  log.info("hub_stopping", {});
  await running.stop();
  return code;
}

async function importKeyCommand(args: readonly string[], defaultDir: string, control: AdminCliControl): Promise<number> {
  const flags = new Map<string, string>();
  for (let i = 1; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if ((flag !== "--file" && flag !== "--data") || !value || flags.has(flag)) return 2;
    flags.set(flag, value);
  }
  const file = flags.get("--file");
  if (args[0] !== "import" || !file) return 2;
  const imported = await importApnsKey(hubPaths(flags.get("--data") ?? defaultDir).apns, file);
  control.out(imported ? "APNs key imported.\n" : "APNs key import failed.\n");
  return imported ? 0 : 1;
}

function realMachine(): HubMachine {
  const runner = createBunCommandRunner();
  return {
    clock: SYSTEM_CLOCK,
    releaseHttp: getWithoutRedirect,
    scheduler: systemScheduler,
    newId,
    randomBytes,
    runner,
    spawnChild,
    execPath: process.execPath,
    listen: listenHub,
    openDatabase: (url) => openDatabase({ url }),
    readNetworkHosts: () => networkHosts(runner),
    fingerprintOf: (cert) => spkiFingerprint(new TextEncoder().encode(cert)),
    dirWritable,
    localOffset: (ms) => -new Date(ms).getTimezoneOffset(),
  };
}

type RunArgs = { readonly ok: true; readonly dataDir?: string; readonly values: HubConfigValues } | { readonly ok: false; readonly error: string };

export function parseHubRunArgs(args: readonly string[]): RunArgs {
  const rest = args[0] === "run" || args[0] === "serve" || args[0] === "trial" ? args.slice(1) : args;
  let dataDir: string | undefined;
  const values: { listen?: string; addrs?: string[]; lan_addr?: string; relay_addr?: string; modules?: string[]; database_url?: string } = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (value === undefined) return { ok: false, error: `${flag ?? ""} needs a value` };
    switch (flag) {
      case "--data":
        dataDir = value;
        break;
      case "--listen":
        values.listen = value;
        break;
      case "--lan-addr":
        values.lan_addr = value;
        break;
      case "--relay-addr":
        values.relay_addr = value;
        break;
      case "--addr":
        values.addrs ??= [];
        values.addrs.push(value);
        break;
      case "--module":
        values.modules ??= [];
        if (value) values.modules.push(value);
        break;
      case "--database-url":
        values.database_url = value;
        break;
      default:
        return { ok: false, error: "unknown hub run argument" };
    }
  }
  return { ok: true, ...(dataDir === undefined ? {} : { dataDir }), values };
}
