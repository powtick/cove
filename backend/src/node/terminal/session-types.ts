// Types and small helpers of the node's terminal layer, kept apart from the state machine in sessions.ts.

import { type SessionExit, type TerminalDisplay, utf8Encode } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import type { Scheduler } from "../../platform/clock.js";
import { NODE_DEFAULT_COLS, NODE_DEFAULT_ROWS, TERMINAL_TAIL_LINES } from "../../shared/constants.js";
import type { Logger } from "../../shared/log.js";
import { type StartTerminalCommand, TERMINAL_SESSION_LABEL, type TerminalHost, type TerminalRecord } from "../terminal-hosts/host.js";
import { NodeTerminal } from "./emulator.js";
import type { TerminalRecords, TerminalSessionRecord, TerminalSetupMeta } from "./records.js";

export interface StartTerminalParams {
  readonly session: string;
  readonly agent: string;
  readonly run: string;
  readonly workspaceId?: string;
  readonly subdir?: string;
  readonly nativeId?: string;
  readonly setup?: TerminalSetupMeta;
  /** The program runs one command: it may be over before anyone attaches, and its last lines are kept. */
  readonly runsCommand?: boolean;
  /** When false (default), a program that already exited before we attached fails `start()`. */
  readonly allowImmediateExit?: boolean;
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
}

/** Not `alive`, the program had ended before anyone attached; the exit says how, as far as the host knows. */
export interface StartedTerminal extends TerminalExit {
  readonly pid?: number;
  readonly cols: number;
  readonly rows: number;
  readonly alive: boolean;
  /** What the host painted when we attached; empty for a fresh terminal. */
  readonly firstScreen: Uint8Array;
  /** Absent during synchronized output. A live session receives its next complete frame through onSnapshot. */
  readonly snapshot: ScreenSnapshot | undefined;
}

export interface ReattachedTerminal extends TerminalExit {
  readonly session: string;
  readonly record: TerminalSessionRecord;
  readonly cols: number;
  readonly rows: number;
  readonly alive: boolean;
  readonly firstScreen: Uint8Array;
  /** Absent during synchronized output. A live session receives its next complete frame through onSnapshot. */
  readonly snapshot: ScreenSnapshot | undefined;
}

export interface TerminalSessionCallbacks {
  readonly onOutput?: (session: string, bytes: Uint8Array, cols: number) => void;
  /** A different stream or foreground now supplies the terminal's input modes. */
  readonly onModes?: (session: string, bytes: Uint8Array) => void;
  readonly onResized?: (session: string, cols: number, rows: number) => void;
  /** A completed screen, after its output or resize, or after rebuilding the emulator. */
  readonly onSnapshot?: (session: string, snapshot: ScreenSnapshot) => void;
  /** The host came back after a start that could not reach it: these sessions can be opened now. */
  readonly onReattached?: (terminal: ReattachedTerminal) => void;
  /** A complete startup listing is available, even if no terminal survived. */
  readonly onStartupInventory?: () => void;
  /** The program ended; a promise it returns settles (never rejects) once the session's exit was handled. */
  readonly onExited?: (session: string, info: TerminalExit & { readonly run?: string; readonly shellSession?: string }) => Promise<void> | void;
}

export interface SessionTerminalsOptions {
  readonly records: TerminalRecords;
  readonly host: TerminalHost;
  readonly scheduler: Scheduler;
  readonly callbacks?: TerminalSessionCallbacks;
  readonly log?: Logger;
}

/** What a host reported about an exit, without its other fields. */
export type ExitFacts = { readonly exitCode?: number; readonly signal?: number | string };

/** An exit as the terminal layer hands it on. */
export interface TerminalExit extends ExitFacts {
  /** The program ran one command, so its last line is worth keeping. */
  readonly command?: boolean;
  /** The last lines the program left on the terminal, wrapped rows joined. Only while the exit is being handled, and only when they are known. */
  readonly tail?: (lines: number) => string[];
}

/** The exit information a host reported, without its other fields. */
export function exitInfo(info: ExitFacts): ExitFacts {
  return {
    ...(info.exitCode === undefined ? {} : { exitCode: info.exitCode }),
    ...(info.signal === undefined ? {} : { signal: info.signal }),
  };
}

/** Why a session closed, in the form the bridge reports (`exit:<code>` / `signal:<name>`). */
export function exitReason(info: ExitFacts): string {
  return info.signal !== undefined ? `signal:${info.signal}` : info.exitCode !== undefined ? `exit:${info.exitCode}` : "exited";
}

/** Longest `last_line` of a session's exit. */
const EXIT_LINE_MAX = 280;

/** How a session's program ended, as the bridge records it on the session; undefined when nothing is known. */
export function sessionExit(info: TerminalExit): SessionExit | undefined {
  const lines = info.command ? (info.tail?.(TERMINAL_TAIL_LINES) ?? []) : [];
  const lastLine = lines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .at(-1);
  if (info.exitCode === undefined && info.signal === undefined) return undefined;
  return {
    ...(info.exitCode === undefined ? {} : { code: info.exitCode }),
    ...(info.signal === undefined ? {} : { signal: String(info.signal) }),
    ...(lastLine === undefined ? {} : { last_line: lastLine.slice(0, EXIT_LINE_MAX) }),
  };
}

function sessionLabel(record: TerminalRecord): string | undefined {
  const session = record.labels[TERMINAL_SESSION_LABEL];
  return session !== undefined && session.length > 0 ? session : undefined;
}

/** The host's records keyed by the Cove session they belong to. */
export function terminalsBySession(records: readonly TerminalRecord[], local: readonly TerminalSessionRecord[]): Map<string, TerminalRecord> {
  const out = new Map<string, TerminalRecord>();
  const addresses = new Map(local.map((r) => [r.session, r.terminal]));
  const external = new Map(local.filter((r) => r.foreground_pid !== undefined).map((r) => [r.terminal, r]));
  for (const record of records) {
    const session = sessionLabel(record);
    if (session !== undefined) {
      // A resume reuses the label. Prefer a live terminal, breaking ties with the saved address.
      const previous = out.get(session);
      if (!previous || (previous.state === record.state ? record.terminal === addresses.get(session) : record.state === "live")) out.set(session, record);
    }
    const agent = external.get(record.terminal);
    if (agent && agent.shell_session === session) out.set(agent.session, record);
  }
  return out;
}

/** A running program normally has no reason. For a finished kept terminal only two reasons are final. */
export function pendingKeepRecovery(terminal: TerminalRecord): boolean {
  if (!terminal.keep || (terminal.state === "live" && terminal.reason === undefined)) return false;
  return terminal.reason !== "exited" && terminal.reason !== "killed";
}

/** A replacement shell inherits the address and labels. Ending a kept program requires both PIDs. */
export function missingKeepPid(terminal: TerminalRecord, savedPid: number | undefined): boolean {
  return terminal.keep === true && (savedPid === undefined || terminal.pid === undefined);
}

/** Whether the live host terminal still runs the program this record started. */
export function sameProgram(record: TerminalSessionRecord, match: TerminalRecord): boolean {
  if (match.state !== "live" || record.terminal !== match.terminal || pendingKeepRecovery(match)) return false;
  if (record.foreground_pid !== undefined && (record.foreground_pid !== match.foreground?.pid || sessionLabel(match) !== record.shell_session)) return false;
  return record.pid === undefined || match.pid === undefined || record.pid === match.pid;
}

export function isGone(error: unknown): boolean {
  return typeof error === "object" && error !== null && "kind" in error && (error.kind === "finished" || error.kind === "not_found");
}

export function mergeExit(first: ExitFacts, second: ExitFacts): ExitFacts {
  const exitCode = second.exitCode ?? first.exitCode;
  const signal = second.signal ?? first.signal;
  return {
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(signal === undefined ? {} : { signal }),
  };
}

/** A blank screen of the given size, for a session whose terminal is already gone. */
export function emptySnapshot(cols: number, rows: number): ScreenSnapshot {
  const screen = new NodeTerminal(cols, rows);
  const snapshot = screen.snapshot();
  screen.dispose();
  return snapshot;
}

/** A fresh session terminal always carries its owner's label. */
export function commandFor(params: StartTerminalParams, display: TerminalDisplay): StartTerminalCommand {
  return {
    command: [params.program, ...params.args],
    ...(params.cwd === undefined ? {} : { cwd: params.cwd }),
    env: params.env,
    labels: { [TERMINAL_SESSION_LABEL]: params.session },
    display,
    cols: params.cols,
    rows: params.rows,
  };
}

/** The node's record of a terminal it started for a session. */
export function recordFor(params: StartTerminalParams, hostRecord: TerminalRecord): TerminalSessionRecord {
  return {
    session: params.session,
    terminal: hostRecord.terminal,
    ...(hostRecord.pid === undefined ? {} : { pid: hostRecord.pid }),
    agent: params.agent,
    run: params.run,
    ...(params.workspaceId === undefined ? {} : { workspace_id: params.workspaceId }),
    ...(params.cwd === undefined ? {} : { cwd: params.cwd }),
    ...(params.subdir === undefined ? {} : { subdir: params.subdir }),
    ...(params.nativeId === undefined ? {} : { native_id: params.nativeId }),
    ...(params.setup === undefined ? {} : { setup: params.setup }),
    ...(params.runsCommand ? { command: true } : {}),
  };
}

/** The program was already gone when we first looked: an immediate exit, unless the caller allows one. A command's last lines are its only output. */
export async function beforeAttachExit(params: StartTerminalParams, hostRecord: TerminalRecord, ended: TerminalExit, callbacks: TerminalSessionCallbacks): Promise<StartedTerminal> {
  if (!params.allowImmediateExit && !params.runsCommand) throw new Error(`agent exited during startup (${ended.signal === undefined ? `exit code ${ended.exitCode ?? 0}` : `signal ${ended.signal}`})`);
  const { cols, rows } = hostRecord;
  const firstScreen = utf8Encode(params.runsCommand ? (ended.tail?.(TERMINAL_TAIL_LINES) ?? []).join("\r\n") : "");
  const screen = new NodeTerminal(cols, rows);
  screen.feed(firstScreen);
  await screen.settled();
  // The command has exited. Its tail is final even if the last frame has no end marker.
  const snapshot = screen.snapshot();
  screen.dispose();
  if (firstScreen.length > 0) {
    callbacks.onOutput?.(params.session, firstScreen, cols);
    callbacks.onSnapshot?.(params.session, snapshot);
  }
  return { ...(hostRecord.pid === undefined ? {} : { pid: hostRecord.pid }), cols, rows, alive: false, ...ended, firstScreen, snapshot };
}

export function deadTerminal(record: TerminalSessionRecord, match: TerminalRecord | undefined, left: TerminalExit | undefined): ReattachedTerminal {
  const ended = { ...(match && exitInfo(match)), ...left };
  const cols = match?.cols ?? NODE_DEFAULT_COLS;
  const rows = match?.rows ?? NODE_DEFAULT_ROWS;
  return { session: record.session, record, cols, rows, alive: false, ...ended, firstScreen: new Uint8Array(), snapshot: emptySnapshot(cols, rows) };
}
