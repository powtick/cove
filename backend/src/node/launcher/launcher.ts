// Node launcher implementing ABP `Launcher`: queries hub `launch_params` (with in-flight `launch_id`),
// assembles service settings (0600 service file) / args / env without ever logging secrets,
// preserves workspace+subdir across `session/close` → `session/resume` (service switch & rollback),
// serializes per-session exit/relaunch cleanup, and starts terminals through the terminal host.
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { LaunchRequest, LaunchSpec } from "@agent-bridge/adapter";
import type { Launcher } from "@agent-bridge/bridge";
import type { Ext } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";
import type * as z from "zod";
import type { NODE_REQUESTS } from "../../ops/node-control.js";
import { programBaseName, resolveLaunchProgram, sameProgramName } from "../../platform/process.js";
import { NODE_DEFAULT_COLS, NODE_DEFAULT_ROWS, NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import { ensureSecureDir, removeIfExists, SECURE_FILE_MODE, writeJsonAtomic } from "../../shared/json-file.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import { isAbsolutePathFor, isPathWithinFor, samePathFor } from "../../shared/path-forms.js";
import type { LaunchEnvFile } from "../../shared/schemas/launch.js";
import { AGENT_CATALOG, type AgentDescriptor } from "../agents/catalog.js";
import { pluginArgs, type ToolWiring } from "../agents/tool-server.js";
import type { NodePaths } from "../storage/paths.js";
import type { SessionTerminals, TerminalSessionCallbacks } from "../terminal/sessions.js";
import type { RepoRegistry } from "../worktrees/repos.js";
import { assembleLaunchArgs, assembleTerminalCommand, extractLoggableLaunchKeyNames, type SettingsMerger, type TerminalCommandAssembly } from "./assemble.js";
import type { AttachmentStager } from "./attachments.js";
import { deriveBaseCwd, externalCredentialsRequired, launchStamp, modelCatalogArgs, ownShell, resolveSafeSubdir, type SessionLaunchContext } from "./launch-helpers.js";
export type LaunchParamsRequest = z.input<typeof NODE_REQUESTS.launch_params.params>;
export type LaunchParamsResult = z.output<typeof NODE_REQUESTS.launch_params.result>;
type LaunchOutcome = { ok: boolean; run?: string; terminal?: { writable: boolean; cols: number; rows: number; screen?: boolean }; reason?: string };

export interface NodeLauncherOptions {
  readonly paths: NodePaths;
  readonly terminals: SessionTerminals;
  readonly repos: RepoRegistry;
  readonly attachments: AttachmentStager;
  readonly fetchLaunchParams: (params: LaunchParamsRequest) => Promise<LaunchParamsResult>;
  readonly isHubConnected: () => boolean;
  readonly defaultCwd: string;
  /** Read at each launch: an agent installed meanwhile can add its directory to the PATH. */
  readonly baseEnv?: () => Readonly<Record<string, string>> | undefined;
  readonly catalog?: Readonly<Record<string, AgentDescriptor>>;
  readonly lookupSessionWorkspace?: (session: string) => string | undefined;
  readonly resolveWorktreePath?: (worktreeOrWorkspaceId: string) => string | undefined;
  readonly settingsMerger?: SettingsMerger;
  /** How to invoke this Cove build, for the launch wrapper (`cove exec`) and the tools (`cove mcp`); absent leaves long-term keys in the terminal env and the tools out. */
  readonly selfCommand?: readonly string[];
  /** Enters the tools in the file of an agent that has no argument for them, and the plugins' skills beside its hooks. */
  readonly addToolServer?: ToolWiring["addToFile"];
  readonly syncSkills?: ToolWiring["syncSkills"];
  readonly onLaunched?: (session: string, workspaceId: string, subdir?: string) => void;
  /** The launched command was over before anyone attached: its exit, which no stream will report. */
  readonly onEndedAtStart?: TerminalSessionCallbacks["onExited"];
  readonly onLiveSessionsChanged?: () => void;
  readonly beforeLaunch?: () => Promise<void>;
  readonly platform?: NodeJS.Platform;
  readonly log?: Logger;
}

export class NodeLauncher implements Launcher {
  readonly #paths: NodePaths;
  readonly #terminals: SessionTerminals;
  readonly #repos: RepoRegistry;
  readonly #attachments: AttachmentStager;
  readonly #fetchLaunchParams: (params: LaunchParamsRequest) => Promise<LaunchParamsResult>;
  readonly #isHubConnected: () => boolean;
  readonly #defaultCwd: string;
  readonly #baseEnv: () => Readonly<Record<string, string>> | undefined;
  readonly #catalog: Readonly<Record<string, AgentDescriptor>>;
  readonly #lookupSessionWorkspace: ((session: string) => string | undefined) | undefined;
  readonly #resolveWorktreePath: ((id: string) => string | undefined) | undefined;
  readonly #settingsMerger: SettingsMerger | undefined;
  readonly #selfCommand: readonly string[] | undefined;
  readonly #toolWiring: ToolWiring;
  readonly #onLaunched: NodeLauncherOptions["onLaunched"];
  readonly #onEndedAtStart: NonNullable<TerminalSessionCallbacks["onExited"]>;
  readonly #onLiveSessionsChanged: (() => void) | undefined;
  readonly #beforeLaunch: (() => Promise<void>) | undefined;
  readonly #platform: NodeJS.Platform;
  readonly #log: Logger;

  readonly #liveSessionCwds = new Map<string, string>();
  readonly #lastSessionContext = new Map<string, SessionLaunchContext>();
  readonly #activeRuns = new Map<string, string>();
  readonly #sessionLocks = new Map<string, Promise<void>>();
  #runSeq = 0;

  constructor(options: NodeLauncherOptions) {
    this.#paths = options.paths;
    this.#terminals = options.terminals;
    this.#repos = options.repos;
    this.#attachments = options.attachments;
    this.#fetchLaunchParams = options.fetchLaunchParams;
    this.#isHubConnected = options.isHubConnected;
    this.#defaultCwd = resolve(options.defaultCwd);
    this.#baseEnv = options.baseEnv ?? (() => undefined);
    this.#catalog = options.catalog ?? AGENT_CATALOG;
    this.#lookupSessionWorkspace = options.lookupSessionWorkspace;
    this.#resolveWorktreePath = options.resolveWorktreePath;
    this.#settingsMerger = options.settingsMerger;
    this.#selfCommand = options.selfCommand;
    this.#toolWiring = { self: options.selfCommand, nodeDir: options.paths.root, addToFile: options.addToolServer, syncSkills: options.syncSkills };
    this.#onLaunched = options.onLaunched;
    this.#onEndedAtStart = options.onEndedAtStart ?? (() => undefined);
    this.#onLiveSessionsChanged = options.onLiveSessionsChanged;
    this.#beforeLaunch = options.beforeLaunch;
    this.#platform = options.platform ?? process.platform;
    this.#log = options.log ?? noopLogger;
  }

  /** Tracks cwd (and optional workspace/subdir) for a session reattached from the node's terminal records. */
  trackSessionCwd(session: string, cwd: string, workspaceId?: string, subdir?: string, run?: string): void {
    const resolvedCwd = resolve(cwd);
    this.#liveSessionCwds.set(session, resolvedCwd);
    this.#onLiveSessionsChanged?.();
    const baseCwd = subdir !== undefined && subdir.length > 0 ? deriveBaseCwd(resolvedCwd, subdir, this.#platform) : resolvedCwd;
    this.#lastSessionContext.set(session, {
      baseCwd,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(subdir === undefined ? {} : { subdir }),
    });
    if (run !== undefined) {
      this.#activeRuns.set(session, run);
    }
  }

  cwdOf(session: string): string | undefined {
    return this.#liveSessionCwds.get(session);
  }

  get platform(): NodeJS.Platform {
    return this.#platform;
  }

  /** The visible screen of a session's terminal, as the node's emulator has it (`session/screen`). */
  screen(session: string): ScreenSnapshot | undefined {
    return this.#terminals.snapshot(session, "viewer");
  }

  /** Deleting a checkout affects every descendant. Unregistering a project only concerns its own sessions. */
  liveSessionsAt(absPath: string, projectIds?: ReadonlySet<string>): number {
    const target = resolve(absPath);
    let count = 0;
    for (const [session, cwd] of this.#liveSessionCwds) {
      if (projectIds) {
        const context = this.#lastSessionContext.get(session);
        if (context !== undefined && samePathFor(this.#platform, context.baseCwd, target) && (!context.workspaceId || projectIds.has(context.workspaceId))) count++;
      } else if (isPathWithinFor(this.#platform, cwd, target)) count++;
    }
    return count;
  }

  launch(session: string, request: LaunchRequest, spec: LaunchSpec, options: { readonly workspace?: string; readonly ext?: Ext; readonly external_auth?: boolean }): Promise<LaunchOutcome> {
    return this.#withSessionLock(session, () => this.#launchUnlocked(session, request, spec, options));
  }

  /** An agent may send its first hook while the host is still reporting the newly started terminal. */
  async liveAgent(session: string): Promise<string | undefined> {
    await this.#sessionLocks.get(session);
    return this.#terminals.liveAgent(session);
  }

  stop(session: string): Promise<void> {
    return this.#terminals.end(session);
  }

  /**
   * Cleans up temporary 0600 launch files and staged attachments on exit.
   * Preserves `#lastSessionContext` so an immediate `session/resume` (or service switch / rollback)
   * restarts in the exact same workspace and `subdir`.
   */
  onSessionEnded(session: string, run?: string): Promise<void> {
    return this.#withSessionLock(session, async () => {
      const currentRun = this.#activeRuns.get(session);
      if (run !== undefined && currentRun !== undefined && currentRun !== run) {
        return;
      }
      this.#activeRuns.delete(session);
      if (this.#liveSessionCwds.delete(session)) this.#onLiveSessionsChanged?.();
      await removeIfExists(this.#paths.launchSettingsFile(session));
      await removeIfExists(this.#paths.launchEnvFile(session));
      await removeIfExists(this.#paths.launchCatalogFile(session));
      await this.#attachments.cleanupSession(session);
    });
  }

  /** Purges stale launch settings, env files and staged attachments on startup. */
  async cleanupStale(activeSessions: ReadonlySet<string>): Promise<void> {
    const launchFiles: string[] = await readdir(this.#paths.launchDir).catch((): string[] => []);
    for (const file of launchFiles) {
      const session = launchSessionOf(file);
      if (session !== undefined && !activeSessions.has(session)) {
        await removeIfExists(join(this.#paths.launchDir, file));
      }
    }

    await this.#attachments.cleanupStale(activeSessions);
  }

  async #launchUnlocked(
    session: string,
    request: LaunchRequest,
    spec: LaunchSpec,
    options: { readonly workspace?: string; readonly ext?: Ext; readonly external_auth?: boolean },
  ): Promise<LaunchOutcome> {
    if (this.#beforeLaunch) {
      await this.#beforeLaunch().catch(() => undefined);
    }

    const stamp = launchStamp(options.ext);
    // P11 adds the top-level flag on create; resume and fork convey the requirement via the hub stamp.
    const externalAuth = externalCredentialsRequired(options.external_auth, stamp?.service);
    const launchParamsResult = await this.#loadLaunchParams(session, stamp?.launch, externalAuth);
    if (!launchParamsResult.ok) return { ok: false, reason: launchParamsResult.reason };
    const launchParams = launchParamsResult.params;
    if (externalAuth && launchParams.settings_file === undefined && Object.keys(launchParams.env).length === 0) {
      this.#log.error("session_launch_failed", { session, mode: request.mode, external_auth: true, code: "auth_required" });
      return { ok: false, reason: "auth_required" };
    }
    return this.#launchWithParams({ session, request, spec, options, launchParams, externalAuth });
  }

  async #launchWithParams(input: {
    readonly session: string;
    readonly request: LaunchRequest;
    readonly spec: LaunchSpec;
    readonly options: { readonly workspace?: string; readonly ext?: Ext; readonly external_auth?: boolean };
    readonly launchParams: LaunchParamsResult;
    readonly externalAuth: boolean;
  }): Promise<LaunchOutcome> {
    const { session, request, spec, options, launchParams, externalAuth } = input;
    const settingsPath = this.#paths.launchSettingsFile(session);
    const envPath = this.#paths.launchEnvFile(session);
    let wroteSettings = false;
    let wroteEnv = false;
    let createdStagedDir = false;
    let committed = false;
    try {
      const prepared = await this.#prepareLaunchTarget({
        session,
        request,
        spec,
        ...(options.workspace === undefined ? {} : { workspaceOption: options.workspace }),
        launchParams,
        settingsPath,
        onStagedDir: () => {
          createdStagedDir = true;
        },
        onWriteSettings: () => {
          wroteSettings = true;
        },
      });
      if (!prepared.ok) return { ok: false, reason: prepared.reason };

      prepared.args.push(...(await modelCatalogArgs(this.#paths.launchCatalogFile(session), launchParams.model_catalog)));
      prepared.args.push(...(await pluginArgs(launchParams, { id: prepared.agentId, tools: this.#findDescriptor(spec.program)?.tools }, session, this.#toolWiring)));
      const command = await this.#terminalCommand({ request, spec, args: prepared.args, launchParams, envPath });
      if (!command.ok) {
        this.#log.error("session_launch_failed", { session, mode: request.mode, code: command.reason });
        return { ok: false, reason: command.reason };
      }
      wroteEnv = command.writeEnvFile;

      const run = `${session}.${++this.#runSeq}`;
      const started = await this.#terminals.start({
        session,
        agent: prepared.agentId,
        run,
        ...(prepared.workspaceId === undefined ? {} : { workspaceId: prepared.workspaceId }),
        ...(prepared.subdir === undefined ? {} : { subdir: prepared.subdir }),
        ...(request.native_session === undefined ? {} : { nativeId: request.native_session }),
        program: command.program,
        args: command.args,
        cwd: prepared.cwd,
        env: command.env,
        cols: NODE_DEFAULT_COLS,
        rows: NODE_DEFAULT_ROWS,
        runsCommand: request.config?.command !== undefined,
      });

      committed = true;
      this.#noteLaunched(session, run, prepared);

      const keyNames = extractLoggableLaunchKeyNames(launchParams.env, launchParams.settings_file);
      this.#log.info("session_launched", {
        session,
        agent: prepared.agentId,
        mode: request.mode,
        pid: started.pid,
        external_auth: externalAuth,
        env_keys: keyNames.env_keys,
        settings_env_keys: keyNames.settings_env_keys,
        has_settings_file: prepared.hasSettingsFile,
      });
      // A command can be over already. Its exit waits for this launch to be answered: it takes the session's lock.
      if (!started.alive) this.#onEndedAtStart(session, { ...started, run });
      return { ok: true, run, terminal: { writable: true, cols: started.cols, rows: started.rows, screen: true } };
    } catch (error) {
      const code = errorCodeForLog(error, "launch_failed");
      this.#log.error("session_launch_failed", { session, mode: request.mode, code });
      return { ok: false, reason: code };
    } finally {
      if (!committed) {
        await removeIfExists(this.#paths.launchCatalogFile(session)).catch(() => undefined);
        if (wroteSettings) await removeIfExists(settingsPath).catch(() => undefined);
        if (wroteEnv) await removeIfExists(envPath).catch(() => undefined);
        if (createdStagedDir) await this.#attachments.cleanupSession(session).catch(() => undefined);
      }
    }
  }

  #noteLaunched(session: string, run: string, started: SessionLaunchContext & { readonly cwd: string }): void {
    const { baseCwd, workspaceId, subdir } = started;
    this.#activeRuns.set(session, run);
    this.#liveSessionCwds.set(session, started.cwd);
    this.#lastSessionContext.set(session, { baseCwd, ...(workspaceId === undefined ? {} : { workspaceId }), ...(subdir === undefined ? {} : { subdir }) });
    if (workspaceId) this.#onLaunched?.(session, workspaceId, subdir);
    this.#onLiveSessionsChanged?.();
  }

  /** The command and environment the terminal gets, with long-term keys moved to a 0600 file when needed. */
  async #terminalCommand(input: {
    readonly request: LaunchRequest;
    readonly spec: LaunchSpec;
    readonly args: readonly string[];
    readonly launchParams: LaunchParamsResult;
    readonly envPath: string;
  }): Promise<TerminalCommandAssembly> {
    const baseEnv = this.#baseEnv() ?? {};
    const program = ownShell(input, baseEnv.SHELL, (name) => this.#findDescriptor(name), this.#platform);
    const resolved = resolveLaunchProgram(program, input.args, { ...baseEnv, ...input.spec.env }, this.#platform);
    const command = assembleTerminalCommand({
      program: resolved.program,
      args: resolved.args,
      baseEnv,
      specEnv: input.spec.env,
      serviceEnv: input.launchParams.env,
      scrub: input.launchParams.scrub,
      sessionId: input.request.abp_session,
      nodeDir: this.#paths.root,
      writesStartupEnv: this.#terminals.capabilities.writesStartupEnv,
      ...(this.#selfCommand === undefined ? {} : { selfCommand: this.#selfCommand }),
      envPath: input.envPath,
      platform: this.#platform,
    });
    if (!command.ok || !command.writeEnvFile) return command;
    const file: LaunchEnvFile = { format: NODE_LOCAL_FORMAT_VERSION, env: input.launchParams.env, ...(input.launchParams.scrub ? { scrub: input.launchParams.scrub } : {}) };
    await writeJsonAtomic(input.envPath, file, SECURE_FILE_MODE);
    return command;
  }

  async #prepareLaunchTarget(input: {
    readonly session: string;
    readonly request: LaunchRequest;
    readonly spec: LaunchSpec;
    readonly workspaceOption?: string;
    readonly launchParams: LaunchParamsResult;
    readonly settingsPath: string;
    readonly onStagedDir: () => void;
    readonly onWriteSettings: () => void;
  }): Promise<
    | {
        readonly ok: true;
        readonly agentId: string;
        readonly args: string[];
        readonly cwd: string;
        readonly baseCwd: string;
        readonly workspaceId?: string;
        readonly subdir?: string;
        readonly hasSettingsFile: boolean;
      }
    | { readonly ok: false; readonly reason: string }
  > {
    const { session, request, spec, workspaceOption, launchParams, settingsPath } = input;
    const prevCtx = this.#lastSessionContext.get(session);
    const workspaceId = launchParams.worktree ?? workspaceOption ?? this.#lookupSessionWorkspace?.(session) ?? prevCtx?.workspaceId;
    const baseCwd = launchParams.worktree ? this.#resolveWorktreePath?.(launchParams.worktree) : this.#resolveBaseCwd(request, spec, workspaceId, prevCtx);
    if (!baseCwd) return { ok: false, reason: "worktree not found" };
    const subdir = launchParams.subdir ?? prevCtx?.subdir;
    const cwdCheck = resolveSafeSubdir(baseCwd, subdir);
    if (!cwdCheck.ok) return { ok: false, reason: cwdCheck.reason };

    const descriptor = this.#findDescriptor(spec.program);
    let stagedDir: string | undefined;
    if (descriptor?.registersStagedDirectory) {
      stagedDir = this.#paths.stagedSessionDir(session);
      input.onStagedDir();
      await ensureSecureDir(stagedDir);
    }

    const assembled = assembleLaunchArgs({
      specArgs: spec.args,
      ...(descriptor?.settingsFlag === undefined ? {} : { settingsFlag: descriptor.settingsFlag }),
      settingsPath,
      ...(launchParams.settings_file === undefined ? {} : { settingsFile: launchParams.settings_file }),
      ...(stagedDir === undefined ? {} : { stagedDir }),
      ...(launchParams.args === undefined ? {} : { extraArgs: launchParams.args }),
      ...(descriptor?.overrideFlags === undefined ? {} : { overrideFlags: descriptor.overrideFlags }),
      ...(descriptor?.mergeSettings === undefined ? {} : { adapterMergeSettings: descriptor.mergeSettings }),
      ...(this.#settingsMerger === undefined ? {} : { mergeSettings: this.#settingsMerger }),
    });
    if (!assembled.ok) return { ok: false, reason: assembled.error };

    if (assembled.mergedSettings !== undefined) {
      input.onWriteSettings();
      await writeJsonAtomic(settingsPath, assembled.mergedSettings, SECURE_FILE_MODE);
    } else {
      // Switching back to subscription: ensure no prior third-party 0600 settings file lingers on disk.
      await removeIfExists(settingsPath);
    }

    return {
      ok: true,
      agentId: descriptor?.id ?? spec.program,
      args: assembled.args,
      cwd: cwdCheck.cwd,
      baseCwd,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(subdir === undefined ? {} : { subdir }),
      hasSettingsFile: assembled.mergedSettings !== undefined,
    };
  }

  async #loadLaunchParams(
    session: string,
    launchId: string | undefined,
    externalAuth: boolean,
  ): Promise<{ readonly ok: true; readonly params: LaunchParamsResult } | { readonly ok: false; readonly reason: string }> {
    if (!this.#isHubConnected()) {
      if (launchId !== undefined || externalAuth) {
        return { ok: false, reason: "hub_offline" };
      }
      return { ok: true, params: { env: {} } };
    }
    try {
      const params = await this.#fetchLaunchParams({
        session,
        ...(launchId === undefined ? {} : { launch_id: launchId }),
      });
      return { ok: true, params };
    } catch (error) {
      return { ok: false, reason: errorCodeForLog(error, "launch_params_failed") };
    }
  }

  #resolveBaseCwd(request: LaunchRequest, spec: LaunchSpec, workspaceId: string | undefined, prevCtx: SessionLaunchContext | undefined): string {
    if (spec.cwd !== undefined && spec.cwd.length > 0) return resolve(spec.cwd);
    if (request.cwd !== undefined && request.cwd.length > 0) return resolve(request.cwd);
    if (workspaceId !== undefined) {
      const wtPath = this.#resolveWorktreePath?.(workspaceId);
      if (wtPath !== undefined) return resolve(wtPath);
      const repo = this.#repos.getById(workspaceId);
      if (repo) return resolve(repo.path);
      if (isAbsolutePathFor(this.#platform, workspaceId)) {
        if (this.#platform === "win32") return workspaceId;
        return resolve(workspaceId);
      }
    }
    if (prevCtx !== undefined) return prevCtx.baseCwd;
    return this.#defaultCwd;
  }

  #findDescriptor(program: string): AgentDescriptor | undefined {
    const base = programBaseName(program, this.#platform);
    const matches = (binary: string) => programBaseName(binary, this.#platform) === base || sameProgramName(program, binary, this.#platform);
    for (const descriptor of Object.values(this.#catalog)) {
      if (descriptor.id === program || descriptor.binary === program || matches(descriptor.binary) || descriptor.extraBinaries?.some(matches) === true) {
        return descriptor;
      }
    }
    return undefined;
  }

  async #withSessionLock<T>(session: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#sessionLocks.get(session) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const next = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    const chain = prev.then(() => next);
    this.#sessionLocks.set(session, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release?.();
      if (this.#sessionLocks.get(session) === chain) {
        this.#sessionLocks.delete(session);
      }
    }
  }
}

/** The session a file in `launch/` belongs to (`<session>.json` settings, `<session>.env.json` keys). */
function launchSessionOf(file: string): string | undefined {
  if (file.endsWith(".models.json")) return file.slice(0, -".models.json".length);
  if (file.endsWith(".env.json")) return file.slice(0, -".env.json".length);
  if (file.endsWith(".json")) return file.slice(0, -".json".length);
  return undefined;
}
