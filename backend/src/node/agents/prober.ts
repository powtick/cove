// Probes installed agents (availability, version, login state) using the data-driven agent catalog
// and emits `agents_probed` ONLY when something changed (ignoring `checked_at`).

import type { BridgeConfig } from "@agent-bridge/bridge";
import { type ConfigOption, isJsonObject } from "@agent-bridge/protocol";

import type { Clock, Scheduler, TimerHandle } from "../../platform/clock.js";
import type { CommandRunner } from "../../platform/process.js";
import { AGENT_MODEL_PROBE_TIMEOUT_MS, AGENT_PROBE_INTERVAL_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { agentUnavailableReasons, type DeviceAgent, DeviceAgentSchema } from "../../shared/schemas/device.js";
import { AGENT_CATALOG, type AgentDescriptor, listAgentDescriptors } from "./catalog.js";

export type LifecycleAgent = NonNullable<BridgeConfig["lifecycle"]>["agents"][number];

export interface ActiveAgentSetup {
  readonly kind: "install" | "login";
  readonly session: string;
}

export interface AgentProberOptions {
  readonly runner: CommandRunner;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly onChanged: (agents: DeviceAgent[]) => void;
  readonly onLifecycleChanged?: (agents: LifecycleAgent[]) => void | Promise<void>;
  readonly getActiveSetup?: (agentId: string) => ActiveAgentSetup | undefined;
  readonly catalog?: Readonly<Record<string, AgentDescriptor>>;
  readonly intervalMs?: number;
  readonly env?: Readonly<Record<string, string>>;
  readonly platform?: NodeJS.Platform;
  readonly readConfig?: (path: string, format: "toml" | "json") => Promise<unknown>;
}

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
  readonly #getActiveSetup: ((agentId: string) => ActiveAgentSetup | undefined) | undefined;
  readonly #intervalMs: number;
  readonly #env: Readonly<Record<string, string>> | undefined;
  readonly #platform: NodeJS.Platform;

  #timer: TimerHandle | undefined;
  #probing: Promise<DeviceAgent[]> | undefined;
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
    this.#getActiveSetup = options.getActiveSetup;
    this.#intervalMs = options.intervalMs ?? AGENT_PROBE_INTERVAL_MS;
    this.#env = options.env;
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
  }

  stop(): void {
    this.#timer?.cancel();
    this.#timer = undefined;
  }

  /** Probes every agent in the catalog and notifies `onChanged` / `onLifecycleChanged` only when state changed. */
  probeNow(): Promise<DeviceAgent[]> {
    // The periodic check, a manual refresh and a launch can all ask for the same configuration files.
    this.#probing ??= this.#probeAll().finally(() => {
      this.#probing = undefined;
    });
    return this.#probing;
  }

  async #probeAll(): Promise<DeviceAgent[]> {
    const checkedAt = new Date(this.#clock.now()).toISOString();
    const results: DeviceAgent[] = [];
    for (const descriptor of this.#descriptors) {
      results.push(await this.#probeOne(descriptor, checkedAt));
    }
    await this.#commitSnapshot(results, true);
    return results;
  }

  /** Re-applies active `setup` overlays onto the latest probe snapshot and emits `onChanged` if anything changed. */
  refreshSetupOverlay(): DeviceAgent[] {
    if (this.#lastAgents.length === 0) return [];
    const next = this.#lastAgents.map((agent) => {
      const setup = this.#getActiveSetup?.(agent.agent);
      const { setup: _prev, ...rest } = agent;
      return DeviceAgentSchema.parse({
        ...rest,
        ...(setup === undefined ? {} : { setup: { kind: setup.kind, session: setup.session } }),
      });
    });
    this.#commitAgentReport(next);
    return next;
  }

  #commitAgentReport(results: DeviceAgent[]): void {
    const nextKey = semanticKey(results);
    this.#lastAgents = results;
    if (nextKey !== this.#lastKey) {
      this.#lastKey = nextKey;
      this.#onChanged(results);
    }
  }

  async #commitSnapshot(results: DeviceAgent[], notifyLifecycle: boolean): Promise<void> {
    this.#commitAgentReport(results);
    if (!notifyLifecycle) return;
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
      };
    });
  }

  async #probeOne(descriptor: AgentDescriptor, checkedAt: string): Promise<DeviceAgent> {
    const setup = this.#getActiveSetup?.(descriptor.id);
    const setupField = setup === undefined ? {} : { setup: { kind: setup.kind, session: setup.session } };

    if (descriptor.alwaysInstalled) {
      return DeviceAgentSchema.parse({
        agent: descriptor.id,
        name: descriptor.name,
        installed: true,
        installable: descriptor.installable,
        login: { state: descriptor.loginAlwaysOk ? "ok" : "unknown" },
        ...setupField,
        checked_at: checkedAt,
      });
    }

    const versionRun = await this.#runner.exec(descriptor.binary, descriptor.versionArgs, {
      timeoutMs: 5000,
      platform: this.#platform,
      ...(this.#env === undefined ? {} : { env: this.#env }),
    });
    const installed = !versionRun.notFound && versionRun.exitCode !== 127;
    if (!installed) {
      return DeviceAgentSchema.parse({
        agent: descriptor.id,
        name: descriptor.name,
        installed: false,
        installable: descriptor.installable,
        login: { state: "unknown" },
        ...setupField,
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
      ...setupField,
      checked_at: checkedAt,
    });
  }

  #probeModelCommand(descriptor: AgentDescriptor, version: string | undefined, args: readonly string[]): Promise<string | undefined> {
    const key = JSON.stringify([descriptor.id, version, args]);
    const cached = this.#modelCommands.get(key);
    if (cached !== undefined) return cached;
    // Some model-list commands consult the agent's service. Do not add that latency to every launch.
    const command = this.#runner
      .exec(descriptor.binary, args, {
        timeoutMs: AGENT_MODEL_PROBE_TIMEOUT_MS,
        platform: this.#platform,
        ...(this.#env === undefined ? {} : { env: this.#env }),
      })
      .then((run) => {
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
    const run = await this.#runner.exec(descriptor.binary, descriptor.loginCheck.args, {
      timeoutMs: 5000,
      platform: this.#platform,
      ...(this.#env === undefined ? {} : { env: this.#env }),
    });
    if (run.notFound || run.timedOut) return { state: "unknown" };
    return classifyLoginOutput(run.stdout, run.stderr, run.exitCode, descriptor.loginCheck);
  }
}
