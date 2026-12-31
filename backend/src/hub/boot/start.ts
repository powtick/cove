// Starting the hub for real: its identity from the data directory, the database migrated, backups and uploads
// recovered, the app on its TLS listener, then the job runner and the aggregator's clock. Stopping runs it backwards. Everything that touches the machine is passed in, so a test
// can start the whole hub on a temporary directory and an in-process database.

import { resolve } from "node:path";

import { Apns } from "../../platform/apns.js";
import { loadApnsKey } from "../../platform/apns-key.js";
import type { SpawnChild } from "../../platform/child.js";
import type { Scheduler } from "../../platform/clock.js";
import { SecretBox } from "../../platform/crypto.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { WorkerPhase } from "../../platform/hub-worker.js";
import type { CommandRunner } from "../../platform/process.js";
import { listenUnixRpc } from "../../platform/unix-rpc.js";
import { RELEASE_PUBLIC_KEY, RELEASE_SPKI } from "../../shared/build.js";
import type { Clock } from "../../shared/clock.js";
import { HUB_MAX_REQUEST_BODY_BYTES, HUB_TICK_INTERVAL_MS, HUB_WS_MAX_MESSAGE_BYTES, MIN_CLIENT_VERSION } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import type { Logger } from "../../shared/log.js";
import { releasePlatform, releaseTarget } from "../../shared/release.js";
import { adminDispatch } from "../admin/dispatch.js";
import { HubApp } from "../app.js";
import { loadSchemaFiles } from "../db/migrations/load.js";
import { readSettings } from "../db/repos/settings.js";
import { hasMacDesktop, listActiveNodesWithDevice } from "../db/repos/updates.js";
import { ensureSchema, type SchemaRefusal } from "../db/schema.js";
import { LocalFsBlobStore } from "../files/fs-blob-store.js";
import { LocalAttachmentStore } from "../files/store.js";
import type { HubIdentity } from "../handlers/context.js";
import { ensureRecurringJobs, jobHandlers } from "../jobs/handlers.js";
import { JobRunner } from "../jobs/runner.js";
import { inboxJobHandlers } from "../modules/inbox/jobs.js";
import { pluginJobHandlers } from "../modules/plugins/jobs.js";
import type { PluginMachine } from "../modules/plugins/module.js";
import { pushJobHandlers } from "../modules/push/jobs.js";
import { refuse } from "../outcome.js";
import { taskJobHandlers } from "../schedules/jobs.js";
import type { Listen } from "../server.js";
import { serveHub } from "../server.js";
import { reportJobHandlers } from "../sessions/reports.js";
import { topicJobHandlers } from "../topics/closing.js";
import { activeExecutable, prepareTrial } from "../updates/activation.js";
import { ReleaseCatalog } from "../updates/catalog.js";
import { ReleasePull } from "../updates/pull.js";
import { type ReleaseHttp, releaseSource } from "../updates/source.js";
import { prepareAddresses } from "./addresses.js";
import { makeBackups } from "./backups.js";
import { type HubConfig, localAddress, ReleaseSourceSchema } from "./config.js";
import { ensureIdentity, recoveryKeyFile } from "./identity.js";
import { type HubPaths, hubPaths } from "./layout.js";
import { runMigration } from "./migrate.js";

/** What the hub uses of the machine it runs on. */
export interface HubMachine {
  readonly clock: Clock;
  readonly releaseHttp?: ReleaseHttp;
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly runner: CommandRunner;
  /** Starts plugins; without it (and `releaseHttp`) the module `plugins` has nothing to run. */
  readonly spawnChild?: SpawnChild;
  /** This program: it runs the plugins written in TypeScript. */
  readonly execPath?: string;
  readonly listen: Listen;
  readonly openDatabase: (url: string) => SqlDatabase;
  readonly readNetworkHosts: () => string[] | Promise<string[]>;
  readonly fingerprintOf: (certPem: string) => string;
  readonly dirWritable: (path: string) => Promise<boolean>;
  /** Minutes east of UTC at that moment, for the daily backup's local time. */
  readonly localOffset: (ms: number) => number;
}

export interface HubStartOptions {
  readonly dataDir: string;
  readonly trial?: boolean;
  readonly reportPreparation?: (phase: WorkerPhase) => void;
  readonly confirmHealthy?: (version: string) => Promise<void>;
  readonly restartHub?: () => void;
  readonly config: HubConfig;
  readonly version: string;
  readonly install: "docker" | "direct";
  /** The environment `pg_dump` runs in. */
  readonly env: Readonly<Record<string, string>>;
  readonly log: Logger;
}

export interface RunningHub {
  readonly app: HubApp;
  readonly paths: HubPaths;
  readonly hub: HubIdentity;
  readonly port: number;
  /** Wake it after writing a job (the domain set up: `backup_daily`). */
  readonly jobs: JobRunner;
  stop(): Promise<void>;
}

export class StartError extends Error {
  constructor(readonly refusal: SchemaRefusal) {
    super(`${refusal.error}: ${refusal.message}`);
  }
}

function hubLifecycle(local: Awaited<ReturnType<typeof listenUnixRpc>>) {
  const release: (() => void | Promise<void>)[] = [];
  let closing: Promise<void> | undefined;
  const stop = () =>
    (closing ??= (async () => {
      const failures: unknown[] = [];
      for (const dispose of [() => local.drain(), ...release.reverse(), () => local.stop()]) {
        try {
          await dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length > 0) throw new AggregateError(failures, "hub shutdown failed");
    })());
  return { release, stop };
}

interface BootContext {
  readonly options: HubStartOptions;
  readonly paths: HubPaths;
  readonly machine: HubMachine;
  readonly db: SqlDatabase;
  readonly hub: HubIdentity;
}

function enabledJobHandlers(app: HubApp, deps: Omit<Parameters<typeof jobHandlers>[0], "uploads">, backup: boolean) {
  const { backup_daily, ...core } = jobHandlers({ ...deps, uploads: app.uploads });
  return {
    ...core,
    ...(backup && { backup_daily }),
    ...(app.push && pushJobHandlers(app.push)),
    ...(app.inbox && inboxJobHandlers(app.inbox)),
    ...(app.schedules && taskJobHandlers(app.schedules, deps.clock)),
    ...(app.plugins && pluginJobHandlers(app.plugins, deps)),
    ...reportJobHandlers(app.sessions),
    ...topicJobHandlers({ sessions: app.sessions, clock: deps.clock, applyEffects: (effects) => app.gateway.applyEffects(effects) }),
  };
}

/** The runner of the background jobs, with the rows of the recurring ones in place. It starts working once it is woken. */
async function prepareJobs(
  app: HubApp,
  deps: Parameters<typeof enabledJobHandlers>[1],
  { machine, backupEnabled, onError }: { readonly machine: HubMachine; readonly backupEnabled: boolean; readonly onError: (task: string, error: unknown) => void },
): Promise<JobRunner> {
  const jobs = new JobRunner({ ...deps, scheduler: machine.scheduler, handlers: enabledJobHandlers(app, deps, backupEnabled), onError });
  const enabled = { pushEnabled: !!app.push, inboxEnabled: !!app.inbox, tasksEnabled: !!app.schedules, pluginsEnabled: !!app.plugins, backupEnabled };
  await ensureRecurringJobs({ ...enabled, db: deps.db, clock: machine.clock, newId: machine.newId, localOffset: machine.localOffset });
  return jobs;
}

function pluginMachine({ options, paths, machine }: Pick<BootContext, "options" | "paths" | "machine">): PluginMachine | undefined {
  const { spawnChild: spawn, execPath, releaseHttp: http, runner } = machine;
  // An update was started from `trial/` and has been moved by the time a plugin starts.
  const bun = options.trial ? resolve(activeExecutable(paths.bin)) : execPath;
  return spawn && bun && http ? { root: paths.plugins, bun, env: options.env, runner, spawn, http } : undefined;
}

async function recoveredBlobs(root: string) {
  const store = new LocalFsBlobStore(root);
  await store.recover();
  return store;
}

function listenRunning(app: HubApp, options: HubStartOptions, identity: { cert: string; key: string }, machine: HubMachine, release: (() => void | Promise<void>)[]) {
  const { config, log } = options;
  let listener: ReturnType<typeof serveHub> | undefined;
  release.push(() => (listener ? listener.stop() : app.close()));
  listener = serveHub(app, machine.listen, {
    ...config.listen,
    tls: { cert: identity.cert, key: identity.key },
    maxMessageBytes: HUB_WS_MAX_MESSAGE_BYTES,
    maxBodyBytes: HUB_MAX_REQUEST_BODY_BYTES,
    newId: machine.newId,
    log,
  });
  return listener;
}

async function prepareDomain(on: BootContext & Pick<Parameters<typeof makeBackups>[0], "onChanged" | "onError">) {
  const backups = makeBackups({ ...on, databaseUrl: on.options.config.database_url, env: on.options.env });
  on.options.reportPreparation?.("preparing");
  const schema = await ensureSchema(on.db, {
    files: loadSchemaFiles(),
    clock: on.machine.clock,
    trial: on.options.trial === true,
    backup: (recorded, hasDomain) => backups.backupBeforeMigration(recorded, hasDomain),
  });
  if (!schema.ok) throw new StartError(schema.refusal);
  on.options.reportPreparation?.("prepared");
  const { transition, version, applied, backup } = schema.report;
  if (transition || applied.length) on.options.log.info("schema_migrated", { transition, version, applied, backup });
  return backups;
}

async function bootUpdates({ options, paths, hub, machine, db }: BootContext, key: Uint8Array, publish: () => Promise<void>, signal: AbortSignal) {
  const target = releaseTarget(releasePlatform(process.platform), process.arch);
  const catalog = new ReleaseCatalog(paths.releases, RELEASE_PUBLIC_KEY, target, hub.version, (version) => options.log.warn("desktop_cache_invalid", { version }));
  await catalog.load();
  const pull =
    target && RELEASE_PUBLIC_KEY && machine.releaseHttp
      ? new ReleasePull({
          catalog,
          current: hub.version,
          hub: target,
          source: releaseSource(options.config.release ?? ReleaseSourceSchema.parse({}), paths.releaseToken, new SecretBox(key, machine.randomBytes), machine.releaseHttp),
          nodes: () => listActiveNodesWithDevice(db),
          hasMacDesktop: () => hasMacDesktop(db),
          now: () => machine.clock.now().getTime(),
          log: options.log,
          changed: async () => {
            if (await readSettings(db)) await publish();
          },
        })
      : undefined;
  return {
    catalog,
    pull,
    update: {
      deferUpdateHealth: true,
      releaseKey: RELEASE_SPKI,
      update: {
        releasePull: pull,
        releases: pull?.downloads(machine.scheduler) ?? catalog.store,
        releasePublicKeyPem: RELEASE_PUBLIC_KEY,
        availableUpdate: () => catalog.available(hub.version),
        upgradeHub: (version: string) =>
          prepareTrial({
            bin: paths.bin,
            store: catalog.store,
            publicKeyPem: RELEASE_PUBLIC_KEY,
            version,
            target,
            runner: machine.runner,
            migrate: (program) => runMigration(program, { dataDir: paths.root, databaseUrl: options.config.database_url, env: options.env, runner: machine.runner, log: options.log, signal }),
          }),
        restartHub: options.restartHub,
      },
    },
  };
}

/** Plugins start last: while an update is on trial, the hub before it may still run the same ones. */
async function becomeHealthy(app: HubApp): Promise<void> {
  await app.confirmUpdateHealth();
  await app.plugins?.approvals?.start();
  await app.plugins?.plugins.start();
}

export async function startHub(options: HubStartOptions, machine: HubMachine): Promise<RunningHub> {
  const { config, log } = options;
  const paths = hubPaths(options.dataDir);
  // Claim the data directory before touching its identity or database. The socket is not usable until boot ends.
  let admin: (text: string) => Promise<unknown> = async () => refuse("db_busy");
  const local = await listenUnixRpc(paths.adminSocket, (text) => admin(text));
  const { release, stop } = hubLifecycle(local);
  try {
    const identity = await ensureIdentity(paths, machine);
    const db = machine.openDatabase(config.database_url);
    release.push(() => db.close());
    const info = { id: identity.id, version: options.version, install: options.install, fingerprint: machine.fingerprintOf(identity.cert) };
    const { hub, startAdvertising, onHostAddresses } = await prepareAddresses(config, machine, info, paths.hostAddresses);
    let app: HubApp | undefined;
    const onError = (task: string, error: unknown): void => log.error(task, { error: error instanceof Error ? error.message : String(error) });
    const deps = { db, clock: machine.clock, newId: machine.newId, randomBytes: machine.randomBytes };
    const backups = await prepareDomain({
      options,
      paths,
      machine,
      db,
      hub,
      onChanged: () => {
        if (app) runDetached("backup_changed", app.gateway.publisher.domain(), onError);
      },
      onError,
    });
    release.push(() => backups.settled());
    await backups.recover();
    const mobilePush = config.modules.includes("push") && config.apns ? new Apns(config.apns, await loadApnsKey(paths.apns), () => machine.clock.now().getTime(), machine.randomBytes) : undefined;
    if (mobilePush) release.push(() => mobilePush.close());
    let worker: JobRunner | undefined;
    const fsBlobStore = await recoveredBlobs(paths.root);
    const stopping = new AbortController();
    const { catalog, update, pull } = await bootUpdates({ options, paths, hub, machine, db }, identity.masterKey, async () => app?.gateway.publisher.domain(), stopping.signal);
    app = await HubApp.start({
      ...update,
      ...deps,
      scheduler: machine.scheduler,
      mobilePush,
      onHostAddresses,
      wakeJobs: () => worker?.wake(),
      modules: config.modules,
      masterKey: identity.masterKey,
      hub,
      // Every start is a new epoch: cursors from before the restart are reset.
      epoch: machine.clock.now().getTime(),
      minClient: MIN_CLIENT_VERSION,
      backups,
      attachmentStore: new LocalAttachmentStore(paths.files),
      fsBlobStore,
      dirWritable: machine.dirWritable,
      plugins: pluginMachine({ options, paths, machine }),
      log,
    });
    const running = app;
    const listener = listenRunning(running, options, identity, machine, release);
    // Before the app closes: it waits for an update in preparation to end.
    release.push(() => stopping.abort());
    release.push(startAdvertising(listener.port, running, onError));
    const backupEnabled = config.modules.includes("backup");
    const jobs = await prepareJobs(running, { ...deps, backups }, { machine, backupEnabled, onError });
    worker = jobs;
    release.push(() => jobs.stop());
    jobs.wake();
    const ticking = machine.scheduler.scheduleEvery(() => runDetached("hub_tick", running.tick(), onError), HUB_TICK_INTERVAL_MS);
    release.push(() => ticking.cancel());
    await options.confirmHealthy?.(hub.version);
    await becomeHealthy(running);
    if (pull) release.push(pull.start(machine.scheduler));
    // An anonymous installer uses the first successful status to wait for the initial check.
    admin = adminDispatch({
      catalog,
      pull,
      ...deps,
      backupEnabled,
      minClient: MIN_CLIENT_VERSION,
      localOffset: machine.localOffset,
      hub,
      app: running,
      backupPath: paths.backups,
      recoveryKeyFile: recoveryKeyFile(paths.recoveryKey),
      wakeJobs: () => jobs.wake(),
      localAddr: localAddress({ ...config.listen, port: listener.port }),
      log,
    });
    return { app: running, paths, hub, port: listener.port, jobs, stop };
  } catch (error) {
    await stop().catch(() => log.error("hub_stop_failed", {}));
    throw error;
  }
}
