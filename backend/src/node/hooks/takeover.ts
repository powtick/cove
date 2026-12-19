// Identify the hook with its adapter, then acquire one foreground process on its own terminal.
// The acquisition is serialized; a held permission hook never occupies the acquisition lane.

import { type AgentDefinition, type HookIdentity, transcriptAccepts } from "@agent-bridge/adapter";
import type { Bridge } from "@agent-bridge/bridge";
import { isJsonObject, parseJson, type Workspace } from "@agent-bridge/protocol";
import { checkoutOf } from "../../ops/types/checkout.js";
import { ADOPTED_ORIGIN, COVE_EXT } from "../../ops/types/session.js";
import { type CommandRunner, sameProgramName } from "../../platform/process.js";
import { TERMINAL_HOST_TIMEOUT_MS } from "../../shared/constants.js";
import { isAbsolutePathFor, relativePathFor } from "../../shared/path-forms.js";
import type { CliHookRequest } from "../../shared/schemas/cli-socket.js";
import type { AgentDescriptor } from "../agents/catalog.js";
import type { NodeLauncher } from "../launcher/launcher.js";
import { openTerminalSession } from "../terminal/bridge.js";
import type { TerminalSessionRecord } from "../terminal/records.js";
import { sameProgram } from "../terminal/session-types.js";
import type { ReattachedTerminal, SessionTerminals } from "../terminal/sessions.js";
import { TERMINAL_SESSION_LABEL, type TerminalHost } from "../terminal-hosts/host.js";
import type { RepoRegistry } from "../worktrees/repos.js";
import type { WorktreeScanner } from "../worktrees/scanner.js";

type Hook = { agent: string; terminal: string; hook_pid: number; shell_session?: string };
interface TakeoverOptions {
  readonly host: TerminalHost;
  readonly terminals: SessionTerminals;
  readonly bridge: Bridge;
  readonly launcher: NodeLauncher;
  readonly worktrees: WorktreeScanner;
  readonly repos: RepoRegistry;
  readonly runner: CommandRunner;
  readonly catalog: Readonly<Record<string, AgentDescriptor>>;
  readonly adapters: readonly AgentDefinition[];
  readonly device: string;
  readonly home: string;
  readonly facts: Record<string, string>;
  readonly version: (agent: string) => string | undefined;
  readonly makeId: () => string;
  readonly platform?: NodeJS.Platform;
}

/** A shared daemon can inherit the first terminal's address and serve other terminals.
 * The short-lived hook itself may be detached, but its parents must lead through the foreground tty. */
export async function descendedFrom(runner: CommandRunner, hookPid: number, foreground: number, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform === "win32") return descendedFromWindows(runner, hookPid, foreground);
  const seen = new Set<number>();
  let pid = hookPid;
  let terminal: string | undefined;
  while (pid > 1 && !seen.has(pid)) {
    seen.add(pid);
    const result = await runner.exec("ps", ["-o", "ppid=,tty=", "-p", String(pid)], { timeoutMs: TERMINAL_HOST_TIMEOUT_MS });
    const fields = result.stdout.trim().split(/\s+/u);
    const [parent, tty] = fields;
    if (result.exitCode !== 0 || !parent || !tty) return false;
    if (pid !== hookPid) {
      if (tty.startsWith("?") || (terminal !== undefined && tty !== terminal)) return false;
      if (pid === foreground) return true;
      terminal = tty;
    }
    pid = Number(parent);
  }
  return false;
}

/** Windows has no tty column: walk parent process ids from the hook to the foreground program. */
async function descendedFromWindows(runner: CommandRunner, hookPid: number, foreground: number): Promise<boolean> {
  const seen = new Set<number>();
  let pid = hookPid;
  while (pid > 4 && !seen.has(pid)) {
    seen.add(pid);
    if (!Number.isSafeInteger(pid)) return false;
    const result = await runner.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`], {
      timeoutMs: TERMINAL_HOST_TIMEOUT_MS,
    });
    const parent = Number(result.stdout.trim());
    if (result.exitCode !== 0 || !Number.isSafeInteger(parent) || parent <= 0) return false;
    if (parent === foreground) return true;
    pid = parent;
  }
  return false;
}

/** The most specific registered checkout or plain directory containing the agent's cwd. */
function placeOf(platform: NodeJS.Platform, scanner: WorktreeScanner, cwd: string) {
  return scanner.latest
    .flatMap((project) => {
      const trees = project.kind === "git" ? project.worktrees : [undefined];
      return trees.flatMap((tree) => {
        const path = tree?.path ?? project.path;
        const subdir = relativePathFor(platform, path, cwd);
        return subdir === undefined ? [] : [{ project, tree, path, subdir }];
      });
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
}

export class TerminalTakeover {
  readonly #options: TakeoverOptions;
  readonly #adapters: ReadonlyMap<string, AgentDefinition>;
  #acquiring: Promise<unknown> = Promise.resolve();

  constructor(options: TakeoverOptions) {
    this.#options = options;
    this.#adapters = new Map(options.adapters.map((adapter) => [adapter.id, adapter]));
  }

  #target(request: CliHookRequest): Hook | undefined {
    if (request.kind === "terminal_hook") return request;
    const shell = this.#options.terminals.record(request.session_id);
    if (!request.hook_pid || !shell?.agent || shell.setup || !this.#options.catalog[shell.agent]?.hostsForegroundAgent) return;
    return { terminal: shell.terminal, shell_session: shell.session, agent: request.agent, hook_pid: request.hook_pid };
  }

  async resolve(request: CliHookRequest): Promise<string | undefined> {
    const hook = this.#target(request);
    if (!hook) return;
    const { home, facts } = this.#options;
    const sources = this.#adapters.get(hook.agent)?.forms.terminal?.sources;
    const payload = parseJson(request.body);
    const identity = payload.ok && isJsonObject(payload.value) && sources?.hooks?.identify(payload.value);
    if (!identity || !sources?.hooks?.required.some((rule) => rule.event === identity.event)) return undefined;
    const native = identity.native_id;
    if (!native) return undefined;
    // A subagent reports to the existing parent only. It can neither acquire nor switch a terminal.
    if (identity.role === "subagent") return this.#bound(hook, native);
    // A shell's ID survives every foreground process. Even a reused native ID needs a fresh PID check.
    if (!hook.shell_session) {
      const known = this.#bound(hook, native);
      if (known) return known;
    }
    if (identity.transcript_path && sources.transcript && !transcriptAccepts(sources.transcript, identity.transcript_path, { home, env: { facts } })) return undefined;
    const acquire = () => this.#acquire(hook, identity, native);
    const acquired = this.#acquiring.then(acquire, acquire);
    this.#acquiring = acquired.catch(() => undefined);
    return acquired;
  }

  #bound(hook: Hook, native: string): string | undefined {
    const { terminals, bridge, launcher } = this.#options;
    const record = terminals.recordAt(hook.terminal);
    if (!record?.foreground_pid || record.agent !== hook.agent || record.shell_session !== hook.shell_session) return;
    const session = bridge.engine.session(record.session);
    return session?.native?.id === native && launcher.cwdOf(record.session) !== undefined ? record.session : undefined;
  }

  async #foreground(hook: Hook) {
    const { host, runner, catalog } = this.#options;
    const current = await host.inspect?.(hook.terminal);
    const fg = current?.foreground;
    const descriptor = catalog[hook.agent];
    if (current?.state !== "live" || current.labels[TERMINAL_SESSION_LABEL] !== hook.shell_session || !fg || !descriptor) return undefined;
    if (hook.shell_session) {
      const shell = this.#options.terminals.record(hook.shell_session);
      if (!shell || !sameProgram(shell, current)) return;
      // If the agent replaced the root shell via exec, there is no shell to return to.
      if (fg.pid === current.pid) return;
    }
    const platform = this.#options.platform ?? process.platform;
    if (!sameProgramName(fg.program, descriptor.binary, platform) && !descriptor.extraBinaries?.some((name) => sameProgramName(fg.program, name, platform))) return undefined;
    if (!(await descendedFrom(runner, hook.hook_pid, fg.pid, platform))) return undefined;
    return { ...current, foreground: fg };
  }

  async #place(cwd: string) {
    const { worktrees, repos } = this.#options;
    const platform = this.#options.platform ?? process.platform;
    let place = placeOf(platform, worktrees, cwd);
    if (!place) {
      await repos.register(await worktrees.projectRoot(cwd), "discovered");
      await worktrees.scanNow();
      place = placeOf(platform, worktrees, cwd);
    }
    return place;
  }

  async #reuse(hook: Hook, previous: TerminalSessionRecord, identity: HookIdentity, native: string): Promise<string | undefined> {
    if (this.#bound(hook, native)) return previous.session;
    if (previous.agent !== hook.agent || !identity.switch) return;
    await this.#options.terminals.bindNative(previous.session, native);
    return previous.session;
  }

  async #acquire(hook: Hook, identity: HookIdentity, native: string): Promise<string | undefined> {
    const { terminals, bridge, makeId } = this.#options;
    const current = await this.#foreground(hook);
    if (!current) return undefined;
    const fg = current.foreground;
    const previous = terminals.recordAt(hook.terminal);
    if (previous && previous.session !== hook.shell_session) {
      if (previous.foreground_pid === undefined || previous.shell_session !== hook.shell_session) return undefined;
      if (previous.foreground_pid === fg.pid) return this.#reuse(hook, previous, identity, native);
      await terminals.release(previous.session);
    }
    const hasSession = bridge.engine.sessions().some((id) => {
      const other = bridge.engine.session(id);
      return other?.agent.id === hook.agent && other.native?.id === native && other.state.presence === "live";
    });
    if (hasSession) return undefined;
    const reportedCwd = fg.cwd || identity.cwd;
    if (!reportedCwd || !isAbsolutePathFor(this.#options.platform ?? process.platform, reportedCwd)) return undefined;
    const cwd = await this.#options.worktrees.physicalPath(reportedCwd);
    const place = await this.#place(cwd);
    const id = makeId();
    const record: TerminalSessionRecord = {
      session: id,
      terminal: current.terminal,
      agent: hook.agent,
      run: id,
      native_id: native,
      pid: current.pid,
      foreground_pid: fg.pid,
      ...(hook.shell_session && { shell_session: hook.shell_session }),
      cwd,
      workspace_id: place?.tree?.id ?? place?.project.id,
      subdir: place?.subdir || undefined,
    };
    const attached = await terminals.takeOver(record, current);
    if (!attached) return undefined;
    try {
      await this.open(attached);
    } catch (error) {
      await terminals.release(id);
      throw error;
    }
    return id;
  }

  async open(attached: ReattachedTerminal, reattach = false): Promise<void> {
    const { bridge, launcher, device, worktrees, version } = this.#options;
    const { session, record, cols, rows } = attached;
    const { agent, run, native_id } = record;
    const cwd = reattach ? launcher.cwdOf(session) : record.cwd;
    if (!agent || !run || !native_id || !cwd) throw new Error("incomplete external terminal record");
    const place = placeOf(this.#options.platform ?? process.platform, worktrees, cwd);
    const tree = place?.tree;
    const workspace: Workspace | undefined = place && {
      id: place.project.id,
      name: place.project.name,
      repo: place.project.repo,
      subdir: record.subdir,
      ...(tree && { branch: tree.branch, worktree: { id: tree.id, name: tree.name, primary: tree.main } }),
    };
    const terminal = { cols, rows, screen: true, writable: true as const };
    await openTerminalSession(bridge, this.#options.terminals, {
      id: session,
      agent,
      source: "terminal",
      native_id,
      external: true,
      run,
      workspace,
      agent_version: reattach ? undefined : version(agent),
      terminal: { ...terminal, writable: false },
      ...(reattach && { reattach: { run } }),
    });
    const stamp = {
      origin: ADOPTED_ORIGIN,
      ...(record.shell_session && { shell_session: record.shell_session }),
      created_by: { kind: "device", device },
      ...(place && { checkout: checkoutOf(place.project.id, place.project.path, tree) }),
      ...(tree && { worktree: tree.id }),
    };
    await bridge.takeOverTerminal(session, { native_id: bridge.engine.session(session)?.native?.id ?? native_id, run, terminal, ext: { [COVE_EXT]: stamp } });
    if (!reattach) launcher.trackSessionCwd(session, cwd, record.workspace_id, record.subdir, run);
    await bridge.onScreen(session, this.#options.terminals.snapshot(session) ?? attached.snapshot);
  }
}
