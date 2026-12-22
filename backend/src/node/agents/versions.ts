// Asks each agent's vendor for its newest version (`docs/architecture/models.md` §2). The answers only add an offer to
// update: a lookup never delays or fails the agent probe, and what cannot be found out is simply not reported.
import * as z from "zod";
import type { Clock, Scheduler, TimerHandle } from "../../platform/clock.js";
import { AGENT_VERSION_INTERVAL_MS, AGENT_VERSION_MAX_BYTES, AGENT_VERSION_RETRY_MS, AGENT_VERSION_TIMEOUT_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import type { AgentDescriptor, AgentVersionSource } from "./catalog.js";

/** Reads a small public text; `undefined` when it cannot. */
export type FetchText = (url: string, options: { readonly timeoutMs: number; readonly maxBytes: number }) => Promise<string | undefined>;

export interface AgentVersionsOptions {
  readonly agents: readonly AgentDescriptor[];
  readonly fetchText: FetchText;
  readonly readConfig: (path: string, format: "toml" | "json") => Promise<unknown>;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
}

const VersionSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^\d+\.\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?$/);
const OS: Partial<Record<NodeJS.Platform, string>> = { darwin: "darwin", linux: "linux", win32: "windows" };
const ARCH: Readonly<Record<string, string>> = { arm64: "arm64", x64: "amd64" };

function readVersion(text: string, field: string | undefined): string | undefined {
  if (field === undefined) return VersionSchema.safeParse(text).data;
  try {
    return z.object({ [field]: VersionSchema }).safeParse(JSON.parse(text)).data?.[field];
  } catch {
    return undefined;
  }
}

export class AgentVersions {
  readonly #options: AgentVersionsOptions;
  readonly #sources: ReadonlyMap<string, AgentVersionSource>;
  readonly #latest = new Map<string, string>();
  readonly #dueAt = new Map<string, number>();
  readonly #running = new Map<string, Promise<void>>();
  #timer: TimerHandle | undefined;
  #onChanged: () => void = () => undefined;

  constructor(options: AgentVersionsOptions) {
    this.#options = options;
    this.#sources = new Map(options.agents.flatMap((agent) => (agent.versionSource === undefined ? [] : [[agent.id, agent.versionSource]])));
  }

  /** The newest version last read; a later lookup that fails does not take it back. */
  latest(agent: string): string | undefined {
    return this.#latest.get(agent);
  }

  start(onChanged: () => void): void {
    if (this.#timer !== undefined) return;
    this.#onChanged = onChanged;
    this.#lookUpDue();
    this.#timer = this.#options.scheduler.scheduleEvery(() => this.#lookUpDue(), AGENT_VERSION_RETRY_MS);
  }

  stop(): void {
    this.#timer?.cancel();
    this.#timer = undefined;
  }

  /** Asks now, for one agent. Calls that overlap share one lookup. */
  refresh(agent: string): Promise<void> {
    const source = this.#sources.get(agent);
    if (source === undefined) return Promise.resolve();
    const running = this.#running.get(agent) ?? this.#lookUp(agent, source).finally(() => this.#running.delete(agent));
    this.#running.set(agent, running);
    return running;
  }

  #lookUpDue(): void {
    const now = this.#options.clock.now();
    for (const agent of this.#sources.keys()) {
      if ((this.#dueAt.get(agent) ?? 0) <= now) runDetached("agent_version", this.refresh(agent));
    }
  }

  async #lookUp(agent: string, source: AgentVersionSource): Promise<void> {
    const { clock, fetchText } = this.#options;
    const url = await this.#address(source);
    const text = url === undefined ? undefined : await fetchText(url, { timeoutMs: AGENT_VERSION_TIMEOUT_MS, maxBytes: AGENT_VERSION_MAX_BYTES });
    const version = text === undefined ? undefined : readVersion(text, source.field);
    this.#dueAt.set(agent, clock.now() + (version === undefined ? AGENT_VERSION_RETRY_MS : AGENT_VERSION_INTERVAL_MS));
    if (version === undefined || version === this.#latest.get(agent)) return;
    this.#latest.set(agent, version);
    this.#onChanged();
  }

  async #address({ url, channel }: AgentVersionSource): Promise<string | undefined> {
    const os = OS[this.#options.platform];
    const arch = ARCH[this.#options.arch];
    if (os === undefined || arch === undefined) return undefined;
    let selected = "";
    if (channel !== undefined) {
      const settings = z.object({ [channel.key]: z.enum(channel.values) }).safeParse(await this.#options.readConfig(channel.file, "json"));
      selected = settings.data?.[channel.key] ?? channel.values[0];
    }
    return url.replace("{channel}", selected).replace("{os}", os).replace("{arch}", arch);
  }
}
