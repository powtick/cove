// Probes installed agents (availability, version, login state) using the data-driven agent catalog
// and emits `agents_probed` ONLY when something changed (ignoring `checked_at`).

import type { BridgeConfig } from "@agent-bridge/bridge";
import { type ConfigOption, isJsonObject } from "@agent-bridge/protocol";

import type { Clock, Scheduler, TimerHandle } from "../../platform/clock.js";
import type { CommandResult, CommandRunner } from "../../platform/process.js";
import { AGENT_MODEL_PROBE_TIMEOUT_MS, AGENT_PROBE_INTERVAL_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { agentUnavailableReasons, type DeviceAgent, DeviceAgentSchema } from "../../shared/schemas/device.js";
import { olderThan } from "../../shared/version.js";
import { AGENT_CATALOG, type AgentDescriptor, listAgentDescriptors } from "./catalog.js";
import type { ProgramEnv } from "./program-env.js";
import type { AgentVersions } from "./versions.js";

export type LifecycleAgent = NonNullable<BridgeConfig["lifecycle"]>["agents"][number];

export type FailedAgentSetup = NonNullable<DeviceAgent["failed_setup"]>;
/** What the report says of an agent's setups. */
export type ReportedSetups = Pick<DeviceAgent, "setup" | "failed_setup" | "finished_setup">;

/** Runs once a setup's agent was probed again, right before that is reported; `undefined` when the probe itself failed. */
export type SettleSetup = (agents: readonly DeviceAgent[] | undefined) => void;

export interface AgentProberOptions {
  readonly runner: CommandRunner;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly onChanged: (agents: DeviceAgent[]) => void;
  readonly onLifecycleChanged?: (agents: LifecycleAgent[]) => void | Promise<void>;
  /** Called for every report, with the agent as last probed. */
  readonly getSetups?: (agent: DeviceAgent) => ReportedSetups;
  /** Whether an update is replacing the agent's files right now. */
  readonly isUpdating?: (agentId: string) => boolean;
  readonly catalog?: Readonly<Record<string, AgentDescriptor>>;
  readonly intervalMs?: number;
  readonly programs?: ProgramEnv;
  readonly versions?: AgentVersions | undefined;
  readonly platform?: NodeJS.Platform;
  readonly readConfig?: (path: string, format: "toml" | "json") => Promise<unknown>;
}

const AGENT_COMMAND_TIMEOUT_MS = 5000;
const SEMVER_RE = /\b(\d+\.\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?)\b/;

function parseVersion(stdout: string, stderr: string): string | undefined {
  const combined = `${stdout}\n${stderr}`;
  const match = SEMVER_RE.exec(combined);
  return match?.[1];
}

function classifyLoginOutput(stdout: string, stderr: string, exitCode: number, check: NonNullable<AgentDescriptor["loginCheck"]>): DeviceAgent["login"] {
  if (check.kind === "exitCode") return exitCode === 0 ? { state: "ok", method: check.method } : { state: "required" };
  if (check.loggedInField) {
    try {
      const status: unknown = JSON.parse(stdout);
      if (isJsonObject(status) && typeof status[check.loggedInField] === "boolean") {
        return status[check.loggedInField] ? { state: "ok", method: check.method } : { state: "required" };
      }
    } catch {
      // A CLI may print plain-text status instead.
    }
  }
  const lower = `${stdout}\n${stderr}`.toLowerCase();
  if (check.expiredKeywords.some((k) => lower.includes(k))) {
    return { state: "expired", method: check.method };
  }
  if (check.requiredKeywords.some((k) => lower.includes(k))) {
    return { state: "required" };
  }
  if (exitCode === 0 && (check.okKeywords.length === 0 || check.okKeywords.some((k) => lower.includes(k)))) {
    return { state: "ok", method: check.method };
  }
  return exitCode === 0 ? { state: "unknown" } : { state: "required" };
}

function isMissing(run: CommandResult): boolean {
  return run.notFound === true || run.exitCode === 127;
}

function semanticKey(agents: readonly DeviceAgent[]): string {
  return JSON.stringify(agents.map(({ checked_at: _ignored, ...rest }) => rest));
}

export class AgentProber {
  readonly #descriptors: readonly AgentDescriptor[];
  readonly #descriptorById: ReadonlyMap<string, AgentDescriptor>;
  readonly #runner: CommandRunner;
  readonly #clock: Clock;
  readonly #scheduler: Scheduler;
  readonly #onChanged: (agents: DeviceAgent[]) => void;
  readonly #onLifecycleChanged: ((agents: LifecycleAgent[]) => void | Promise<void>) | undefined;
  readonly #getSetups: AgentProberOptions["getSetups"];
  readonly #isUpdating: NonNullable<AgentProberOptions["isUpdating"]>;
  readonly #intervalMs: number;
  readonly #programs: ProgramEnv | undefined;
  readonly #versions: AgentVersions | undefined;
  readonly #platform: NodeJS.Platform;

  #timer: TimerHandle | undefined;
  #probing: Promise<DeviceAgent[]> | undefined;
  /** The probe that starts when the running one is done, for setups that ended meanwhile. */
  #next: { readonly settles: SettleSetup[]; readonly done: Promise<void> } | undefined;
  /** What the last probe found, without the setups and versions reported on top of it. */
  #found: DeviceAgent[] = [];
  #lastAgents: DeviceAgent[] = [];
  #lastKey: string | undefined;
  #lastLifecycleKey: string | undefined;
  readonly #readConfig: NonNullable<AgentProberOptions["readConfig"]>;
  readonly #options = new Map<string, ConfigOption[]>();
  readonly #modelCommands = new Map<string, Promise<string | undefined>>();

  constructor(options: AgentProberOptions) {
    this.#descriptors = listAgentDescriptors(options.catalog ?? AGENT_CATALOG);
    this.#descriptorById = new Map(this.#descriptors.map((descriptor) => [descriptor.id, descriptor]));
    this.#runner = options.runner;
    this.#clock = options.clock;
    this.#scheduler = options.scheduler;
    this.#onChanged = options.onChanged;
    this.#onLifecycleChanged = options.onLifecycleChanged;
    this.#getSetups = options.getSetups;
    this.#isUpdating = options.isUpdating ?? (() => false);
    this.#intervalMs = options.intervalMs ?? AGENT_PROBE_INTERVAL_MS;
    this.#programs = options.programs;
    this.#versions = options.versions;
    this.#platform = options.platform ?? process.platform;
    this.#readConfig = options.readConfig ?? (() => Promise.resolve(undefined));
  }

  get latest(): readonly DeviceAgent[] {
    return this.#lastAgents;
  }

  start(immediate = true): void {
    if (this.#timer) return;
    if (immediate) {
      runDetached("agents_probe", this.probeNow());
    }
    this.#timer = this.#scheduler.scheduleEvery(() => {
      runDetached("agents_probe", this.probeNow());
    }, this.#intervalMs);
    this.#versions?.start(() => this.refreshReport());
  }

  stop(): void {
    this.#timer?.cancel();
    this.#timer = undefined;
    this.#versions?.stop();
  }

  /** Probes every agent in the catalog and notifies `onChanged` / `onLifecycleChanged` only when state changed. */
  probeNow(): Promise<DeviceAgent[]> {
    // The periodic check, a manual refresh and a launch can all ask for the same configuration files.
    this.#probing ??= this.#probeAll().finally(() => {
      this.#probing = undefined;
    });
    return this.#probing;
  }

  /**
   * Probes again after a setup of `agent` ended. A probe already running may have looked at the agent before that, so it
   * is not shared: the next one starts when it is done, and serves every setup that ended in between.
   */
  probeAfterSetup(agent: string, settle: SettleSetup): Promise<void> {
    this.#programs?.forget(agent);
    if (this.#versions !== undefined) runDetached("agent_version", this.#versions.refresh(agent));
    if (this.#next === undefined) {
      const settles: SettleSetup[] = [];
      this.#next = { settles, done: this.#probeNext(settles) };
    }
    this.#next.settles.push(settle);
    return this.#next.done;
  }

  async #probeNext(settles: readonly SettleSetup[]): Promise<void> {
    // At least one turn, so that `#next` is set before it is taken.
    do await this.#probing?.catch(() => undefined);
    while (this.#probing !== undefined);
    this.#next = undefined;
    let settled = false;
    const settleAll = (agents: readonly DeviceAgent[] | undefined) => {
      settled = true;
      for (const settle of settles) settle(agents);
    };
    this.#probing = this.#probeAll(settleAll).finally(() => {
      this.#probing = undefined;
    });
    try {
      await this.#probing;
    } finally {
      if (!settled) {
        settleAll(undefined);
        this.refreshReport();
      }
    }
  }

  async #probeAll(settle?: SettleSetup): Promise<DeviceAgent[]> {
    const checkedAt = new Date(this.#clock.now()).toISOString();
    const found: DeviceAgent[] = [];
    for (const descriptor of this.#descriptors) {
      found.push(await this.#probeUnlessUpdating(descriptor, checkedAt));
    }
    this.#found = found;
    settle?.(found);
    this.refreshReport();
    await this.#reportLifecycle();
    return this.#lastAgents;
  }

  /**
   * An update replaces the program's files, and for a moment there is none. Until it is done, what was found before
   * stands: the agent does not leave the menus, and nothing starts the program in the middle of it.
   */
  async #probeUnlessUpdating(descriptor: AgentDescriptor, checkedAt: string): Promise<DeviceAgent> {
    const before = this.#found.find((agent) => agent.agent === descriptor.id);
    const kept = () => (this.#isUpdating(descriptor.id) ? before : undefined);
    return kept() ?? this.#probeOne(descriptor, checkedAt).then((found) => kept() ?? found);
  }

  /** Reports what the last probe found with the setups and newest versions of now; `onChanged` runs only when that changed. */
  refreshReport(): void {
    if (this.#found.length === 0) return;
    const next = this.#found.map((agent) => this.#withSetup(agent));
    const nextKey = semanticKey(next);
    this.#lastAgents = next;
    if (nextKey === this.#lastKey) return;
    this.#lastKey = nextKey;
    this.#onChanged(next);
  }

  #withSetup(agent: DeviceAgent): DeviceAgent {
    const latest = this.#versions?.latest(agent.agent);
    return {
      ...agent,
      ...(latest !== undefined && agent.version !== undefined && olderThan(agent.version, latest) ? { latest_version: latest } : {}),
      ...this.#getSetups?.(agent),
    };
  }

  async #reportLifecycle(): Promise<void> {
    const lifecycle = this.lifecycleAgents();
    const nextLifecycleKey = JSON.stringify(lifecycle);
    if (nextLifecycleKey === this.#lastLifecycleKey) return;
    this.#lastLifecycleKey = nextLifecycleKey;
    if (this.#onLifecycleChanged) {
      await this.#onLifecycleChanged(lifecycle);
    }
  }

  /** Converts latest probe results into ABP `bridge.lifecycle@1` agent descriptors. */
  lifecycleAgents(): LifecycleAgent[] {
    return this.#lastAgents.map((agent) => {
      const descriptor = this.#descriptorById.get(agent.agent);
      const reasons = agentUnavailableReasons(agent);
      return {
        id: agent.agent,
        ...(descriptor?.launchConfig === undefined ? {} : { config: [...descriptor.launchConfig, ...(this.#options.get(agent.agent) ?? [])] }),
        ...(agent.version === undefined ? {} : { version: agent.version }),
        ...(reasons.length === 0 ? {} : { unavailable: { reasons } }),
        ...(descriptor?.supportsExternalAuth ? { external_auth: true } : {}),
        ...(descriptor?.runsCommand ? { command: true } : {}),
      };
    });
  }

  async #probeOne(descriptor: AgentDescriptor, checkedAt: string): Promise<DeviceAgent> {
    if (descriptor.alwaysInstalled) {
      return DeviceAgentSchema.parse({
        agent: descriptor.id,
        name: descriptor.name,
        installed: true,
        installable: descriptor.installable,
        login: { state: descriptor.loginAlwaysOk ? "ok" : "unknown" },
        checked_at: checkedAt,
      });
    }

    let versionRun = await this.#run(descriptor, descriptor.versionArgs);
    if (isMissing(versionRun) && (await this.#programs?.locate(descriptor))) versionRun = await this.#run(descriptor, descriptor.versionArgs);
    const installed = !isMissing(versionRun);
    if (!installed) {
      return DeviceAgentSchema.parse({
        agent: descriptor.id,
        name: descriptor.name,
        installed: false,
        installable: descriptor.installable,
        login: { state: "unknown" },
        checked_at: checkedAt,
      });
    }

    const version = parseVersion(versionRun.stdout, versionRun.stderr);
    let models: DeviceAgent["models"];
    const [login, options] = await Promise.all([
      this.#probeLogin(descriptor),
      descriptor.probeConfig?.({
        read: this.#readConfig,
        models: (rows) => {
          models = rows;
        },
        command: (args) => this.#probeModelCommand(descriptor, version, args),
      }),
    ]);
    if (options !== undefined) this.#options.set(descriptor.id, options);
    return DeviceAgentSchema.parse({
      agent: descriptor.id,
      name: descriptor.name,
      installed: true,
      installable: descriptor.installable,
      ...(version === undefined ? {} : { version }),
      login,
      ...(models === undefined ? {} : { models }),
      checked_at: checkedAt,
    });
  }

  #probeModelCommand(descriptor: AgentDescriptor, version: string | undefined, args: readonly string[]): Promise<string | undefined> {
    const key = JSON.stringify([descriptor.id, version, args]);
    const cached = this.#modelCommands.get(key);
    if (cached !== undefined) return cached;
    // Some model-list commands consult the agent's service. Do not add that latency to every launch.
    const command = this.#run(descriptor, args, AGENT_MODEL_PROBE_TIMEOUT_MS).then((run) => {
      if (run.exitCode === 0 && run.stdout.trim() !== "") return run.stdout;
      // A fetch that times out or is unavailable should not hide choices until the agent is upgraded.
      this.#modelCommands.delete(key);
      return undefined;
    });
    this.#modelCommands.set(key, command);
    return command;
  }

  async #probeLogin(descriptor: AgentDescriptor): Promise<DeviceAgent["login"]> {
    if (descriptor.loginAlwaysOk) return { state: "ok" };
    if (!descriptor.loginCheck) return { state: "unknown" };
    const run = await this.#run(descriptor, descriptor.loginCheck.args);
    if (run.notFound || run.timedOut) return { state: "unknown" };
    return classifyLoginOutput(run.stdout, run.stderr, run.exitCode, descriptor.loginCheck);
  }

  #run(descriptor: AgentDescriptor, args: readonly string[], timeoutMs = AGENT_COMMAND_TIMEOUT_MS): Promise<CommandResult> {
    const env = this.#programs?.current;
    return this.#runner.exec(descriptor.binary, args, { timeoutMs, platform: this.#platform, ...(env === undefined ? {} : { env }) });
  }
}
