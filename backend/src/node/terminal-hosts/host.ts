// The terminal host interface (docs/architecture/terminals.md §2): node never holds a PTY itself; a
// terminal manager does, through one adapter per manager. The node uses only these capabilities and
// never branches on which manager is behind them.

import type { TerminalDisplay } from "@agent-bridge/protocol";
import type { LoginKeychain } from "../../shared/schemas/device.js";

/** The label every Cove session terminal carries; the node finds its terminals again by it. */
export const TERMINAL_SESSION_LABEL = "cove.session";

/** How the host takes part in answering the program's terminal queries (terminals.md §5). */
export type TerminalQueryAnswers = "all" | "partial" | "none";

/** What an adapter declares; differences between terminal managers are data, not branches. */
export interface TerminalHostCapabilities {
  /** Who answers the program's terminal queries: the host alone, the host and the node's emulator, or only the node. */
  readonly queryAnswers: TerminalQueryAnswers;
  /** The host writes a terminal's startup environment to disk (herdr-core's `terminals.json`). */
  readonly writesStartupEnv: boolean;
  /** Programs keep running when the node restarts or is upgraded. */
  readonly survivesNodeRestart: boolean;
  /** Programs keep running when the host itself restarts (an upgrade). */
  readonly survivesHostRestart: boolean;
  /** An attach stream begins with a picture of the screen as it is now. */
  readonly firstScreen: boolean;
}

/** A terminal command: what to run, where, with what environment and labels, at what size. */
export interface StartTerminalCommand extends AttachOptions {
  /** Program and arguments. */
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  /** Labels the host keeps with the terminal; node finds its own terminals by {@link TERMINAL_SESSION_LABEL}. */
  readonly labels: Readonly<Record<string, string>>;
}

/** A terminal as the host knows it. */
export interface TerminalRecord {
  /** The host's id for the terminal (`t7`, for herdr-core). */
  readonly terminal: string;
  readonly state: "live" | "finished";
  readonly labels: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
  readonly pid?: number;
  /** Current foreground process group leader in an interactive shell. */
  readonly foreground?: { readonly pid: number; readonly program: string; readonly cwd: string };
  /** The host recovers this terminal in place after a loss (herdr-core `keep`, which herdr-app turns on). */
  readonly keep?: boolean;
  readonly exitCode?: number;
  readonly signal?: number | string;
  readonly reason?: string;
}

/** Filters a list: terminals carrying all of these labels, finished ones too when asked. */
export interface TerminalListFilter {
  readonly labels?: Readonly<Record<string, string>>;
  readonly all?: boolean;
}

export interface AttachOptions {
  readonly display?: TerminalDisplay;
  /** The viewer's size; used for the first screen and only claimed once this viewer types or resizes. */
  readonly cols: number;
  readonly rows: number;
}

export interface AttachHandlers {
  /** Program output: the first screen (when declared) and then live bytes, in order. */
  onOutput(bytes: Uint8Array): void;
  /** The stream is over; nothing more arrives on it. */
  onClosed(info: { readonly reason?: string; readonly exitCode?: number; readonly signal?: number | string }): void;
}

/** An open stream to one terminal. */
export interface TerminalAttachment {
  /** Input that must not count as a person typing: it takes neither the size nor the quiet period. */
  write(bytes: Uint8Array): void;
  /** Changes the terminal's size, as a client taking over the terminal face does. */
  resize(cols: number, rows: number): void;
  /** Changes display facts without taking size control. */
  display?(display: TerminalDisplay): void;
  /** Stops watching; the program keeps running. */
  close(): void;
}

/** What ending a program was observed to do. */
export interface EndTerminalResult {
  readonly exitCode?: number;
  readonly signal?: number | string;
  readonly reason?: string;
}

/** Something the host reports about terminals it holds. */
export type TerminalHostEvent =
  | { readonly type: "exit"; readonly terminal: string; readonly exitCode?: number; readonly signal?: number | string; readonly reason?: string }
  | { readonly type: "lost"; readonly terminal: string; readonly reason?: string }
  | { readonly type: "restart"; readonly terminal?: string }
  | { readonly type: "resize"; readonly terminal: string; readonly cols: number; readonly rows: number };

export interface TerminalHostCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly reason?: string;
  readonly login_keychain?: LoginKeychain;
}

export interface TerminalHost {
  readonly capabilities: TerminalHostCapabilities;
  /** A passive observation; a poll must never initiate a connection. */
  readonly online: boolean;
  /** Registration can be missing even when a manually started host answers the socket. */
  registrationError?(): Promise<{ name: string; action: string } | undefined>;
  /** Optional host-specific health check for the device view and CLI. */
  diagnose?(fix: boolean): Promise<TerminalHostCheck | undefined>;
  /** Starts the program in a new terminal; resolves once it runs. */
  start(command: StartTerminalCommand): Promise<TerminalRecord>;
  /** Terminals carrying all of `filter.labels` (all terminals when empty). */
  list(filter?: TerminalListFilter): Promise<readonly TerminalRecord[]>;
  /** Facts about a particular local terminal, when the host can verify its foreground process. */
  inspect?(terminal: string): Promise<TerminalRecord | undefined>;
  /** Signals only the identified foreground program of an external terminal. */
  signalForeground?(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  /** Opens a stream: first screen, then live output; writes, resizes and closes on it. */
  attach(terminal: string, options: AttachOptions, handlers: AttachHandlers): Promise<TerminalAttachment>;
  /** Hangs up, then terminates, then kills; resolves with what was observed. */
  end(terminal: string): Promise<EndTerminalResult>;
  /** The screen and up to `lines` rows above it as plain text, of a live terminal or of a finished one not yet removed. */
  read(terminal: string, lines: number): Promise<string>;
  /** Discards a finished terminal. An absent terminal is already removed. A live one must be refused. */
  removeFinished(terminal: string): Promise<void>;
  /** Exit, loss, restart and size changes of the terminals this host holds. Returns an unsubscribe function. */
  onEvent(listener: (event: TerminalHostEvent) => void): () => void;
  /** The terminal a program's environment says it runs in, when it is one of this host's; undefined otherwise. */
  recognize(env: Readonly<Record<string, string>>): string | undefined;
  /** Closes the host's connections; programs keep running. */
  close(): void;
}

/** A fixed error name for a host that cannot be used (terminals.md §3): too old, or the wrong protocol generation. */
export const TERMINAL_HOST_INCOMPATIBLE = "terminal_host_incompatible";
/** A fixed error name for a host that cannot be reached at all. */
export const TERMINAL_HOST_UNAVAILABLE = "terminal_host_unavailable";
/** A fixed error name for a host socket or pipe this process may not open (Windows: hc runs elevated, or the pipe is busy). */
export const TERMINAL_HOST_ACCESS_DENIED = "terminal_host_access_denied";

/** An error whose name is one of the fixed names above. */
export class TerminalHostError extends Error {
  readonly code: string;

  constructor(code: string, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = code;
    this.code = code;
  }
}
