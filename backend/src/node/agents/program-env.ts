// The environment agents are looked up and started with: the node's own, plus the directories their installers use.
// A node keeps the PATH it was started with, so an agent installed later would stay unseen until a restart.
import { type CommandRunner, extendPath } from "../../platform/process.js";
import { AGENT_PREFIX_TIMEOUT_MS } from "../../shared/constants.js";
import { envValue } from "../../shared/env.js";
import { isAbsolutePathAnyPlatform, joinPathFor } from "../../shared/path-forms.js";
import type { AgentDescriptor, AgentInstallDirs } from "./catalog.js";

export interface ProgramEnvOptions {
  /** The node's own environment; without one, programs inherit the process environment as it is. */
  readonly env: Readonly<Record<string, string>> | undefined;
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
  readonly runner: CommandRunner;
  readonly agents: readonly AgentDescriptor[];
}

export class ProgramEnv {
  readonly #platform: NodeJS.Platform;
  readonly #runner: CommandRunner;
  /** Agents whose installer was already asked for its directory. */
  readonly #asked = new Set<string>();
  #env: Readonly<Record<string, string>> | undefined;

  constructor({ env, homeDir, platform, runner, agents }: ProgramEnvOptions) {
    this.#platform = platform;
    this.#runner = runner;
    this.#env = env;
    this.#add(agents.flatMap((agent) => fixedDir(agent.installDirs, env ?? {}, homeDir, platform) ?? []));
  }

  get current(): Readonly<Record<string, string>> | undefined {
    return this.#env;
  }

  /** Looks for an agent that was not found where its installer puts programs. True when there is a new place to look. */
  async locate(agent: AgentDescriptor): Promise<boolean> {
    const prefix = agent.installDirs?.prefix?.[this.#platform === "win32" ? "windows" : "posix"];
    if (prefix === undefined || this.#env === undefined || this.#asked.has(agent.id)) return false;
    this.#asked.add(agent.id);
    const run = await this.#runner.exec(prefix.program, prefix.args, { timeoutMs: AGENT_PREFIX_TIMEOUT_MS, platform: this.#platform, env: this.#env });
    // A login shell may print something of its own first.
    const dir = run.exitCode === 0 ? run.stdout.trim().split(/\r?\n/).at(-1)?.trim() : undefined;
    if (dir === undefined || !isAbsolutePathAnyPlatform(dir)) return false;
    return this.#add([prefix.bin === "" ? dir : joinPathFor(this.#platform, dir, prefix.bin)]);
  }

  /** An install may have moved things: ask its installer again. */
  forget(agent: string): void {
    this.#asked.delete(agent);
  }

  #add(dirs: readonly string[]): boolean {
    if (this.#env === undefined) return false;
    const before = envValue(this.#env, "PATH", this.#platform);
    // Without a PATH the system's default applies; a PATH of only these directories would hide it.
    if (before === undefined) return false;
    this.#env = extendPath(this.#env, dirs, "after", this.#platform);
    return envValue(this.#env, "PATH", this.#platform) !== before;
  }
}

function fixedDir(dirs: AgentInstallDirs | undefined, env: Readonly<Record<string, string>>, homeDir: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return dirs?.posix === undefined ? undefined : joinPathFor(platform, homeDir, dirs.posix);
  const base = dirs?.windows === undefined ? undefined : envValue(env, dirs.windows.variable, platform);
  return base === undefined || dirs?.windows === undefined ? undefined : joinPathFor(platform, base, dirs.windows.path);
}
