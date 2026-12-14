import type { AgentDefinition } from "@agent-bridge/adapter";
import type { InputPart, TodoEntry } from "@agent-bridge/protocol";

import type { TerminalSize, World } from "../world.js";

/** How a script opens a session. */
export interface StartOptions {
  /** The terminal size to open at; default the world's (`World.size`), else the script's own (a recording's size). */
  readonly size?: TerminalSize;
}

/**
 * What a capability suite needs from an agent: how to start a session and
 * how to make the agent do things, in the agent's own native terms. Echo
 * has a script for everything it can show; attachments, plan approvals and
 * other on-screen dialogs only a real agent shows. A real agent gets a
 * script driven by its recorded scenarios, and cases whose stimuli
 * it lacks are skipped.
 */
export interface AgentScript {
  readonly agent: AgentDefinition;
  /** The agent version the script's sessions report (a real agent's recorded version). Default `1.0.0`. */
  readonly version?: string;
  /** Opens a live session in a writable terminal; returns its id. */
  start(world: World, options?: StartOptions): Promise<string>;
  /** Play up to the live work, then its outcome. On finish, replace the recorded child message with the text the client sent. */
  background?(world: World, session: string, scenario: string, phase: "start" | "finish", text?: string): Promise<void>;
  /** A native notification can join a foreground turn instead of waiting for idle. */
  readonly midTurnDelivery?: boolean;
  /** The agent records the user message the bridge typed (or local typing) and starts working. */
  deliver?(world: World, session: string, text?: string): Promise<void>;
  /** The agent takes text typed while it works into the running turn and records it. Default: `deliver`. */
  deliverSteer?(world: World, session: string, text?: string): Promise<void>;
  /** The agent of a session the bridge launched comes up and waits for input (its first hooks, its idle report, its input box). */
  ready?(world: World, session: string): Promise<void>;
  /**
   * The agent answers in text. `id` is the id its item should get, where the
   * agent's records let a script choose one (a case that needs it says so;
   * an agent whose records name no message keeps ids of its own).
   */
  reply?(world: World, session: string, text: string, options?: { final?: boolean; id?: string }): Promise<void>;
  /** Streamed text of a reply that is not final yet. */
  stream?(world: World, session: string, id: string, append: string): Promise<void>;
  /** A tool call, and later its result. */
  toolCall?(world: World, session: string, id: string, name: string, kind?: string): Promise<void>;
  toolResult?(world: World, session: string, id: string, output: string): Promise<void>;
  /** The turn ends. */
  endTurn?(world: World, session: string, options?: { interrupted?: boolean }): Promise<void>;
  /** A permission request; resolves with the interaction id once the bridge shows it. `held` resolves with the hook's HTTP answer. */
  permission?(world: World, session: string, tool: string): Promise<{ interaction: string; held: Promise<{ status: number; body: unknown }> }>;
  /** The user answers at the terminal. */
  answerAtTerminal?(world: World, session: string, interaction: string, option: string): Promise<void>;
  /**
   * A question; by default one single-choice question. `shape` asks for
   * another kind: multiple choice, free text, several questions at once.
   */
  question?(world: World, session: string, id: string, shape?: { readonly mode?: "single" | "multi" | "text"; readonly count?: number }): Promise<string>;
  /** A form with a required string and an integer. */
  form?(world: World, session: string, id: string): Promise<string>;
  /** The agent rewinds to before `turn`. */
  rewind?(world: World, session: string, turn: string): Promise<void>;
  /** The agent's rewind view, opened by the bridge's rewind step machine, goes back to before the turn whose prompt is `prompt` (an agent whose rewind is a view on screen). */
  takeRewind?(world: World, session: string, prompt: string): Promise<void>;
  /** The process the bridge launched for a fork of `from` (at its latest point) starts as `session`: its hooks and records, as the agent writes them for a fork (the history copied, or referred to). */
  forkStarted?(world: World, from: string, session: string): Promise<void>;
  /** A setting the bridge changed shows up (in the agent's records or on its screen). */
  configChanged?(world: World, session: string, id: string, value: string): Promise<void>;
  /** The agent names the session. */
  title?(world: World, session: string, title: string): Promise<void>;
  /** The agent writes its to-do list (a to-do tool call `id`). */
  todos?(world: World, session: string, id: string, entries: readonly TodoEntry[]): Promise<void>;
  /** The agent says in one line what it is doing; without `text` it stops saying it. */
  activity?(world: World, session: string, text?: string): Promise<void>;
  /** The screen shows the agent's input box holding `text` (`""`: nothing typed). */
  inputBox?(world: World, session: string, text: string): Promise<void>;
  /**
   * A session the user started outside the bridge, as the product finds it:
   * observed through the agent's own hooks or records, never typed into; the
   * product does not know its version. Returns its id. The other methods
   * (`deliver`, `endTurn`, …) work on it as on the script's own sessions.
   */
  external?(world: World): Promise<string>;
  /** A past session of the agent on this machine, in which it answered `text`, where the agent keeps its history. Returns the file's path. */
  history?(world: World, native: string, text: string): Promise<string>;
  /** The agent records the user message the bridge typed, with the image or file `part` attached. */
  deliverAttachment?(world: World, session: string, part: Extract<InputPart, { type: "image" | "attachment" }>): Promise<void>;
  /** The agent asks to approve a plan (on screen); resolves with the interaction id. */
  planApproval?(world: World, session: string): Promise<string>;
  /** Another dialog shows up on screen (trust this folder, …); resolves with the interaction id. */
  dialog?(world: World, session: string): Promise<string>;
  /** The agent takes the keys the bridge typed for an on-screen interaction: the dialog leaves the screen. */
  takeAnswer?(world: World, session: string, interaction: string): Promise<void>;
  /** The agent records that it took the input the bridge typed (queued while it works), before it records the user message. */
  take?(world: World, session: string, text?: string): Promise<void>;
  /** A custom slash command file `name` with this description, where the agent keeps them (before the session starts). */
  commandFile?(world: World, name: string, description: string): Promise<void>;
  /** The agent's records name a slash command (a skill) it found. */
  skill?(world: World, session: string, name: string): Promise<void>;
}
