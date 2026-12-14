/**
 * What an adapter knows about the agent's own files beyond the running
 * session: history to import, slash commands, and folder trust. All pure:
 * the product lists directories and reads files when the bridge asks.
 */
import type { Result, SlashCommand, Timestamp } from "@agent-bridge/protocol";

import type { HookTarget, InstallPlan } from "./hooks.js";
import type { PathContext } from "./transcript.js";

/** A native session found in the agent's history. */
export interface NativeSessionInfo {
  readonly native_id: string;
  /** Working directory; the product derives the workspace from it (never on the wire). */
  readonly cwd?: string;
  readonly title?: string;
  readonly created_at?: Timestamp;
  readonly last_activity_at?: Timestamp;
  readonly resumable: boolean;
}

/** What an entry of a listed history directory is. */
export type HistoryEntry =
  /** A directory to list as well (an agent that keeps one directory per project). */
  | "directory"
  /** One session's record file. */
  | "session"
  /** Anything else: left alone. */
  | "other";

/** How many directory levels below a history root the bridge lists at most. */
export const MAX_HISTORY_DEPTH = 4;

/** The agent's session history on this machine (`bridge.import@1`). */
export interface HistorySource {
  /** Directories to list. Never a file that lists every session of the machine. */
  roots(ctx: PathContext): string[];
  /**
   * What an entry of a listed directory is. Directories are listed in turn,
   * at most {@link MAX_HISTORY_DEPTH} levels below a root, each once.
   */
  classify(path: string): HistoryEntry;
  /**
   * Reads what the list needs from the head and tail of a session file. `path`
   * is the file's path, for an agent whose records do not name the session
   * (the id is the name of its directory).
   */
  summarize(head: Uint8Array, tail: Uint8Array, path?: string): NativeSessionInfo | undefined;
}

/** Where slash commands come from (`session.commands@1`). */
export interface CommandSource {
  /** Built-in commands of this agent version. */
  builtin(version: string | undefined): SlashCommand[];
  /** Directories holding custom commands and skills. */
  dirs?(ctx: PathContext & { readonly cwd?: string }): string[];
  /** One command file → a command. */
  parse?(path: string, content: Uint8Array): SlashCommand | undefined;
}

/** Folder trust, written ahead of time (with the user's consent) so the trust prompt does not block a new session. */
export interface TrustSource {
  target(ctx: PathContext): HookTarget;
  plan(existing: string | undefined, cwd: string): Result<InstallPlan, string>;
}
