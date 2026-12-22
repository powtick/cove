// Temporary terminal manager for `agent/install`, `agent/update` and `agent/login` (`op_call` `agent/setup`,
// `docs/architecture/models.md` §2). Reuses the terminal layer's ABP `shell` sessions, extracts login URLs/device codes
// into `login_hint`, automatically closes & forgets the temporary terminal on exit, re-probes agent availability/login
// status, and keeps the end of a failed install's or update's output for the device report. What a login prints is never kept.
import type { Bridge } from "@agent-bridge/bridge";
import type { JsonValue } from "@agent-bridge/protocol";

import { resolveLaunchProgram } from "../../platform/process.js";
import { AGENT_SETUP_TAIL_CHARS, AGENT_SETUP_TAIL_LINES, NODE_DEFAULT_COLS, NODE_DEFAULT_ROWS } from "../../shared/constants.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { DeviceAgent } from "../../shared/schemas/device.js";
import { type AgentSetupParams, AgentSetupParamsSchema } from "../../shared/schemas/node.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { openTerminalSession } from "../terminal/bridge.js";
import { exitReason, type ReattachedTerminal, type SessionTerminals, type TerminalExit } from "../terminal/sessions.js";
import { AGENT_CATALOG, type AgentDescriptor, type AgentSetupCommand } from "./catalog.js";
import { type LoginHint, LoginHintScanner } from "./login-hints.js";
import type { AgentProber, FailedAgentSetup, ReportedSetups } from "./prober.js";
import type { ProgramEnv } from "./program-env.js";

export { type AgentSetupParams, AgentSetupParamsSchema } from "../../shared/schemas/node.js";

export interface LoginHintEvent extends LoginHint {
  readonly session: string;
}

export interface AgentSetupManagerOptions {
  readonly terminals: SessionTerminals;
  readonly prober: AgentProber;
  readonly getBridge: () => Bridge | undefined;
  readonly generateId: () => string;
  readonly homeDir: string;
  readonly onLoginHint: (hint: LoginHintEvent) => void;
  readonly catalog?: Readonly<Record<string, AgentDescriptor>>;
  readonly programs?: ProgramEnv;
  readonly platform?: NodeJS.Platform;
  readonly log?: Logger;
}

type SetupKind = AgentSetupParams["kind"];

interface ActiveSetupRecord {
  readonly kind: SetupKind;
  readonly agent: string;
  readonly session: string;
  readonly decoder: TextDecoder;
  readonly scanner: LoginHintScanner | undefined;
}

interface FailedSetup {
  readonly report: FailedAgentSetup;
  /** The version the failure left the agent at. Another one means it was installed or updated some other way. */
  readonly version: string | undefined;
}

/** The end of a program's output, short enough for a device report. */
function outputTail(lines: readonly string[]): string {
  const text = lines.join("\n").trim();
  if (text.length <= AGENT_SETUP_TAIL_CHARS) return text;
  // Drop the line the cut went through.
  return text.slice(-AGENT_SETUP_TAIL_CHARS).replace(/^[^\n]*\n/, "");
}

/** Whether an install or update went wrong, by how its program ended and what the probe after it found. */
function hasFailed(kind: FailedAgentSetup["kind"], exit: TerminalExit, found: DeviceAgent | undefined): boolean {
  if (exit.signal !== undefined || (exit.exitCode ?? 0) !== 0) return true;
  // An installer can also end well and leave nothing the node can start. An update has only its exit to go by.
  return kind === "install" ? found?.installed === false : exit.exitCode === undefined;
}

function fail(name: string, message: string, extra?: Record<string, JsonValue>): OpCallOutcome {
  return { ok: false, error: { name, retryable: false, message, ...(extra ?? {}) } };
}

export class AgentSetupManager {
  readonly #terminals: SessionTerminals;
  readonly #prober: AgentProber;
  readonly #getBridge: () => Bridge | undefined;
  readonly #generateId: () => string;
  readonly #homeDir: string;
  readonly #onLoginHint: (hint: LoginHintEvent) => void;
  readonly #catalog: Readonly<Record<string, AgentDescriptor>>;
  readonly #programs: ProgramEnv | undefined;
  readonly #platform: NodeJS.Platform;
  readonly #log: Logger;

  readonly #byAgent = new Map<string, ActiveSetupRecord>();
  readonly #bySession = new Map<string, ActiveSetupRecord>();
  readonly #failed = new Map<string, FailedSetup>();
  /** The session of each agent's last setup that ended. */
  readonly #finished = new Map<string, string>();

  constructor(options: AgentSetupManagerOptions) {
    this.#terminals = options.terminals;
    this.#prober = options.prober;
    this.#getBridge = options.getBridge;
    this.#generateId = options.generateId;
    this.#homeDir = options.homeDir;
    this.#onLoginHint = options.onLoginHint;
    this.#catalog = options.catalog ?? AGENT_CATALOG;
    this.#programs = options.programs;
    this.#platform = options.platform ?? process.platform;
    this.#log = options.log ?? noopLogger;
  }

  /** What `agents_probed` says of the setups of an agent, given as last probed. */
  setupsOf({ agent, version }: DeviceAgent): ReportedSetups {
    const active = this.#byAgent.get(agent);
    const finished = this.#finished.get(agent);
    const pastes = active?.kind === "login" && this.#catalog[agent]?.loginPastesCode === true;
    let failed = this.#failed.get(agent);
    if (failed !== undefined && failed.version !== version) {
      this.#failed.delete(agent);
      failed = undefined;
    }
    return {
      ...(active === undefined ? {} : { setup: { kind: active.kind, session: active.session, ...(pastes ? { pastes_code: true } : {}) } }),
      ...(failed === undefined ? {} : { failed_setup: failed.report }),
      ...(finished === undefined ? {} : { finished_setup: { session: finished } }),
    };
  }

  /** Whether an update of the agent is running; not once its program ended, though `setup` is reported until the next probe. */
  isUpdating(agentId: string): boolean {
    const active = this.#byAgent.get(agentId);
    return active?.kind === "update" && this.#bySession.has(active.session);
  }

  /** Whether `session` is a temporary agent setup terminal. */
  isSetupSession(session: string): boolean {
    return this.#bySession.has(session);
  }

  /** Handles `op_call { op: "agent/setup", params }` by starting a temporary terminal and a `shell` Bridge session. */
  async start(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = AgentSetupParamsSchema.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    const { kind, agent } = parsed.data;
    const descriptor = this.#catalog[agent];
    if (!descriptor) return fail("not_found", `unknown agent: ${agent}`);

    const existing = this.#byAgent.get(agent);
    if (existing) {
      return fail("setup_in_progress", `${agent} already has an active ${existing.kind} terminal`, { session: existing.session });
    }

    const commandOutcome = await this.#resolveCommand(kind, descriptor);
    if (!commandOutcome.ok) return commandOutcome.error;

    const bridge = this.#getBridge();
    if (!bridge) return fail("internal", "bridge is not initialized");

    const sessionId = parsed.data.session ?? this.#generateId();
    const record: ActiveSetupRecord = {
      kind,
      agent,
      session: sessionId,
      decoder: new TextDecoder("utf-8", { fatal: false }),
      scanner: kind === "login" ? new LoginHintScanner() : undefined,
    };
    this.#byAgent.set(agent, record);
    this.#bySession.set(sessionId, record);
    this.#failed.delete(agent);

    const run = `${sessionId}.1`;
    try {
      const started = await this.#terminals.start({
        session: sessionId,
        agent: "shell",
        run,
        program: commandOutcome.command.program,
        args: commandOutcome.command.args,
        cwd: this.#homeDir,
        env: { ...this.#programs?.current, ...commandOutcome.command.env },
        cols: NODE_DEFAULT_COLS,
        rows: NODE_DEFAULT_ROWS,
        setup: { kind, agent },
        allowImmediateExit: true,
      });

      await openTerminalSession(bridge, this.#terminals, {
        id: sessionId,
        agent: "shell",
        source: "terminal",
        title: `${kind} ${descriptor.name}`,
        run,
        terminal: { writable: true, cols: started.cols, rows: started.rows, screen: true },
      });

      if (started.alive) await bridge.onScreen(sessionId, this.#terminals.snapshot(sessionId) ?? started.snapshot);

      this.#prober.refreshReport();
      this.#log.info("agent_setup_started", { session: sessionId, agent, kind, pid: started.pid });

      if (!started.alive) await this.onSessionExited(sessionId, started);

      return { ok: true, result: { session: sessionId } };
    } catch (error) {
      this.#byAgent.delete(agent);
      this.#bySession.delete(sessionId);
      await this.#terminals.end(sessionId);
      const code = errorCodeForLog(error, "launch_failed");
      this.#log.error("agent_setup_failed", { session: sessionId, agent, kind, code });
      return fail("launch_failed", error instanceof Error ? error.message : String(error));
    }
  }

  /** Reattaches a surviving setup terminal from the node's terminal records after a restart. */
  async reattach(terminal: ReattachedTerminal): Promise<void> {
    const setup = terminal.record.setup;
    const bridge = this.#getBridge();
    if (!setup || !bridge) return;

    const record: ActiveSetupRecord = {
      kind: setup.kind,
      agent: setup.agent,
      session: terminal.session,
      decoder: new TextDecoder("utf-8", { fatal: false }),
      scanner: setup.kind === "login" ? new LoginHintScanner() : undefined,
    };
    this.#byAgent.set(setup.agent, record);
    this.#bySession.set(terminal.session, record);

    const descriptor = this.#catalog[setup.agent];
    const run = terminal.record.run ?? `${terminal.session}.1`;
    if (terminal.firstScreen.length > 0) this.onOutput(terminal.session, terminal.firstScreen, terminal.cols);
    await openTerminalSession(bridge, this.#terminals, {
      id: terminal.session,
      agent: "shell",
      source: "terminal",
      title: `${setup.kind} ${descriptor?.name ?? setup.agent}`,
      reattach: { run },
      terminal: { writable: true, cols: terminal.cols, rows: terminal.rows, screen: true },
    });
    await bridge.onTerminalResized(terminal.session, terminal.cols, terminal.rows);
    await this.#terminals.settled(terminal.session);
    await bridge.onScreen(terminal.session, this.#terminals.snapshot(terminal.session) ?? terminal.snapshot);
    this.#prober.refreshReport();

    if (!terminal.alive) await this.onSessionExited(terminal.session, terminal);
  }

  /** Scans live PTY output of a login setup terminal and forwards newly discovered login hints to the hub. */
  onOutput(session: string, bytes: Uint8Array, cols: number): void {
    const record = this.#bySession.get(session);
    if (!record?.scanner || bytes.byteLength === 0) return;
    const text = record.decoder.decode(bytes, { stream: true });
    for (const hint of record.scanner.feed(text, cols)) {
      this.#onLoginHint({ session, ...hint });
    }
  }

  /**
   * Automatically closes & forgets the temporary Bridge session on process exit and re-probes agents. The setup stays
   * reported until that probe is done, so that clients go straight from it to the agent's new state.
   */
  async onSessionExited(session: string, exit: TerminalExit): Promise<void> {
    const record = this.#bySession.get(session);
    if (!record) return;
    this.#bySession.delete(session);

    if (record.scanner) {
      const tail = record.decoder.decode();
      if (tail.length > 0) {
        for (const hint of record.scanner.feed(tail)) {
          this.#onLoginHint({ session, ...hint });
        }
      }
      for (const hint of record.scanner.flush()) {
        this.#onLoginHint({ session, ...hint });
      }
    }

    const reason = exitReason(exit);
    const bridge = this.#getBridge();
    // Read before the session is gone: a stopped setup is no failure, and the terminal is dropped after this.
    const stopped = bridge?.engine.session(session)?.close !== undefined;
    const output = record.kind === "login" || stopped ? "" : outputTail(exit.tail?.(AGENT_SETUP_TAIL_LINES) ?? []);
    if (bridge) {
      await bridge.closeSession(session, reason).catch(() => undefined);
      await bridge.forgetSession(session).catch(() => undefined);
    }

    this.#log.info("agent_setup_finished", { session, agent: record.agent, kind: record.kind, reason });
    await this.#prober
      .probeAfterSetup(record.agent, (agents) => {
        if (this.#byAgent.get(record.agent) === record) this.#byAgent.delete(record.agent);
        this.#finished.set(record.agent, session);
        if (record.kind === "login" || stopped) return;
        const found = agents?.find((agent) => agent.agent === record.agent);
        if (!hasFailed(record.kind, exit, found)) return;
        const { version } = found ?? this.#prober.latest.find((agent) => agent.agent === record.agent) ?? {};
        this.#failed.set(record.agent, { report: { kind: record.kind, session, output }, version });
      })
      .catch(() => undefined);
  }

  async #resolveCommand(kind: SetupKind, descriptor: AgentDescriptor): Promise<{ readonly ok: true; readonly command: AgentSetupCommand } | { readonly ok: false; readonly error: OpCallOutcome }> {
    let command: AgentSetupCommand | undefined;
    if (kind === "install") {
      command = this.#platform === "win32" ? descriptor.windowsInstallCommand : descriptor.installCommand;
      if (!descriptor.installable || !command) {
        return { ok: false, error: fail("not_installable", `${descriptor.id} cannot be installed automatically`) };
      }
    } else {
      command = kind === "update" ? descriptor.updateCommand : descriptor.loginCommand;
      if (!command) {
        const name = kind === "update" ? "not_installable" : "login_not_supported";
        return { ok: false, error: fail(name, `${descriptor.id} does not support ${kind}`) };
      }
      let known = this.#prober.latest.find((a) => a.agent === descriptor.id);
      if (!known?.installed) {
        const refreshed = await this.#prober.probeNow();
        known = refreshed.find((a) => a.agent === descriptor.id);
      }
      if (!known?.installed) {
        return { ok: false, error: fail("not_installed", `${descriptor.id} is not installed on this device`) };
      }
    }
    const resolved = resolveLaunchProgram(command.program, command.args, this.#programs?.current ?? {}, this.#platform);
    return { ok: true, command: { ...command, ...resolved } };
  }
}
