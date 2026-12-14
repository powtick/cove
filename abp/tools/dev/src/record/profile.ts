// What the recorder needs to know about one agent: a profile, written next
// to its adapter (`adapters/<agent>/test/record.ts`, default export
// `record(kit)`). The recorder itself (this directory) knows no agent: it
// finds the profiles, sets up the lab, runs the standard scenarios and asks
// the profile wherever agents differ (how to launch, answer a dialog, enter
// plan mode, leave). Adding an agent touches only adapters/ and fixtures/.
//
// Profiles import only types from here; what they need at run time comes in
// the kit, or from the run they are handed.
import type { AgentDefinition, HookEndpoint } from "@agent-bridge/adapter";

import type { background } from "./background.js";
import type { LineTransform } from "./files.js";
import type { Run } from "./run.js";
import type { Scenario } from "./scenarios.js";
import type { ScrubPattern, ScrubRule } from "./scrub.js";

export type { LineTransform } from "./files.js";
export type { Run } from "./run.js";
export type { Scenario } from "./scenarios.js";
export type { ScrubPattern, ScrubRule } from "./scrub.js";

/** How permissions are set for a scenario: agents ask (permission scenarios), or everything is allowed. */
export type Permissions = "ask" | "allow";

export interface LaunchOptions {
  readonly permissions: Permissions;
  /** Whether the workspace is trusted ahead of time (default true). */
  readonly trusted?: boolean;
  /** A stronger model for a scenario the cheap one cannot trigger. */
  readonly upgraded?: boolean;
  /**
   * Animations: `reduced` (the default) turns them off where the agent has a
   * setting for it, so a recording holds what changes on the screen rather
   * than thirty frames a second of a spinner; `default` keeps them.
   */
  readonly motion?: "default" | "reduced";
  /** Arguments after everything else. */
  readonly extra?: readonly string[];
  /** Environment variables for this launch (a feature switch a scenario needs). */
  readonly env?: Readonly<Record<string, string>>;
}

export interface AgentLab {
  /** `<lab>/<short>`. */
  readonly root: string;
  /** The agent's isolated home. */
  readonly home: string;
  readonly lab: string;
  readonly short: string;
}

export interface Workspace {
  /** `<lab>/<agent>/ws/<name>`. */
  readonly parent: string;
  /** The repository the agent runs in: `<parent>/repo`. */
  readonly cwd: string;
}

/** Run-time helpers a profile gets from the recorder. */
export interface RecordKit {
  readonly background: typeof background;
  /** The user's real home, resolved. */
  realHome(): string;
  /** Writes a file, creating its directory; `mode` for secrets. */
  put(path: string, text: string, mode?: number): void;
  /** Copies a credential file into the lab, readable only by the user (the recorder deletes the copies afterwards). */
  copySecret(from: string, to: string): void;
  /** Replaces long strings under `value` with a marker of their size, and long containers from `depth` 2 down. */
  omitLong(value: unknown, min: number, maxContainer?: number): unknown;
  /** A transform that parses JSON lines and applies `fn` (undefined: the line as it was). */
  jsonLines(fn: (record: Record<string, unknown>) => Record<string, unknown> | undefined): LineTransform;
  /** The number of the first numbered dialog option whose label matches. */
  option(screen: string, label: RegExp): string | undefined;
  /** Presses Ctrl-C, waits for the agent's "press again to exit" prompt (if it shows one), and presses it again. */
  quitWithCtrlC(r: Run, session: string, again: RegExp): Promise<void>;
  /** The test MCP server that asks for a form (tools/dev/src/record/mcp-form-server.ts), copied into the lab. */
  readonly mcpFormServer: string;
}

/** The hook events the scenarios wait for, by the agent's names. */
export interface HookNames {
  /** A prompt was taken (a turn starts). */
  readonly prompt: readonly string[];
  /** A turn ended. */
  readonly stop: string;
  /** A tool call starts. */
  readonly tool: string;
  /** Compaction finished. */
  readonly compacted?: string;
  /** The agent notifies the user (a dialog left open). */
  readonly notification?: string;
}

/** A scenario's launch when it needs environment switches: those switches, and a note for the fixture. */
export interface LaunchFeature {
  readonly env?: Readonly<Record<string, string>>;
  readonly note?: string;
}

/** How the agent is talked to in the standard scenarios, wherever agents differ. */
export interface Dialect {
  readonly hooks: HookNames /** After the input box is first ready (for example, leaving a mode that would not ask for permissions). */;
  afterStart?(r: Run): Promise<void>;
  /** Answers an open permission dialog: allow once. */
  allow(r: Run): Promise<void>;
  /** Answers an open permission dialog: deny. */
  deny(r: Run): Promise<void>;
  /** The prompt that makes the agent ask for a permission (default: the plain request). */
  writePrompt?(base: string): string;
  /** Key that sends text typed while the agent works into the running turn. */
  readonly steerKey: string;
  /** Key that queues text typed while the agent works for after the turn. */
  readonly queueKey: string;
  /** The agent takes typed input at the next tool boundary: the queue scenario's first turn then runs no tool. */
  readonly queueAtToolBoundary?: boolean;
  /** How prompts name the agent's own tools and ways. */
  readonly words: {
    /** The question tool ("AskUserQuestion tool"). */
    readonly question: string;
    /** The to-do tool, where there is one. */
    readonly todo?: string;
    /** How to ask for a sub-agent that runs one command and reports. */
    readonly subagent: string;
    /** How to say "start this command in the background" (followed by the command in backticks). */
    readonly background: string;
  };
  /** Questions: plan mode first (an agent that asks only there); a question with several choices too. */
  readonly question?: {
    readonly planMode?: boolean;
    readonly multi?: boolean;
    readonly several?: boolean;
    /** How to answer if this version asks without a client interaction or a terminal picker. */
    readonly withoutPicker?: (r: Run) => Promise<void>;
  };
  /** Sends a multi-select question's answers (the agent's own way: a submit tab, a key). Default: Enter. */
  submitMulti?(r: Run): Promise<void>;
  /** At the permission dialog, opens the field where an instruction is added to the allowing option, and types it. */
  amend?(r: Run, instruction: string): Promise<void>;
  /** Whether the dialog's choices are on the screen (default: a numbered option). */
  dialogShown?(screen: string): boolean;
  /** Enters plan mode in place. */
  planMode(r: Run): Promise<void>;
  /** In plan mode: asks for a plan (`ask`) and approves it at the terminal. */
  planApproval(r: Run, ask: string): Promise<void>;
  /** In plan mode: asks for a plan (`ask`) and sends feedback instead of approving it. Leaves the agent ready or exits. */
  planFeedback(r: Run, ask: string): Promise<void>;
  /**
   * The rewind view (Esc twice), as `view` shows it: `list` is the heading
   * of a list of prompts with "(current)" selected at the bottom (up moves to
   * a prompt); without it the view starts at the last prompt. `restore`: the
   * agent then asks what to restore.
   */
  readonly rewind: { readonly view: RegExp; readonly list?: RegExp; readonly restore?: boolean };
  /** A slash command can stay in the input box after Enter (the completion was only taken in): whether `screen` shows `command` still typed. */
  stillTyped?(screen: string, command: string): boolean;
  /** Keys that clear the input box. */
  readonly clearInput: readonly string[];
  /** The slash command that leaves the agent. */
  readonly exitCommand: string;
  /** A local command with output of its own (cost, status, usage). */
  readonly localCommand: string;
  /** Answers the trust dialog of a new directory with the option that trusts it. */
  trust(r: Run): Promise<void>;
  /** Switches the permission mode in place. */
  setMode(r: Run): Promise<void>;
  /** A mode for `session/resume` with another mode. */
  readonly otherMode: string;
  /** The in-place model picker (opened and left with Esc), where it does not save a default. */
  readonly modelPicker?: string;
  /** A model for `session/resume` with another model. */
  readonly otherModel: string;
  /** The reasoning effort: a command or picker opened in place, or a resume with the model id of another effort. */
  readonly effort: { readonly command?: string; readonly resumeModel?: string };
  /** Fork: launching a fork of the exited session, or the agent's own command. */
  readonly fork: "launch" | "command";
  /** After `/review` was typed: picks what to review where the agent asks. */
  review?(r: Run): Promise<void>;
  /** Answers the MCP form at the terminal the agent's own way, where its form has no fields to type into. */
  answerForm?(r: Run): Promise<void>;
  /** The MCP form: the key to the next field, and whether Down then reaches the button that accepts. */
  readonly form: { readonly next: string; readonly toButton?: string };
  /** The MCP tool call is approved first where the agent asks (returns whether it did). */
  approveTool?(r: Run): Promise<boolean>;
  /** The to-do scenario's launch: environment switches and a note. */
  readonly todos?: LaunchFeature;
  /** The prompt suggestion scenario's launch: environment switches that turn suggestions on, and a note. */
  readonly suggestions?: LaunchFeature;
  /** Scenarios this agent cannot record, and why (✅⚠️❌ as in spec/conformance.md). */
  readonly skip?: Readonly<Record<string, string>>;
  /** Scenarios run with the stronger model. */
  readonly upgrade?: readonly string[];
  /** Permissions other than the scenario's. */
  readonly permissions?: Readonly<Record<string, Permissions>>;
}

/** Everything the recorder knows about one agent. */
export interface RecordProfile {
  /** Extra scenarios and native variants of standard ones, by name. */
  readonly scenarios?: readonly Scenario[];
  readonly adapter: AgentDefinition;
  /** Name on the command line and directory in the lab. */
  readonly short: string;
  /** The real executable (run inside the sandbox). */
  program(): string;
  /** Model flags; the label goes into `meta.json`. */
  model(options: LaunchOptions): { args: string[]; label: string };
  /** Prepares the isolated home (again for each run, with its endpoint); returns the credential copies to delete afterwards. */
  setup(lab: AgentLab, endpoint: HookEndpoint, secretEnv: Readonly<Record<string, string>>): string[];
  /** Per workspace: folder trust ahead of time (or not, for the trust dialog scenarios). */
  prepare(lab: AgentLab, ws: Workspace, trusted: boolean): void;
  /** Agent environment beyond the base one. */
  env(lab: AgentLab, secretEnv: Readonly<Record<string, string>>, options: LaunchOptions): Record<string, string>;
  /** Facts for the session (real paths; the recorder scrubs them). */
  facts(lab: AgentLab): Record<string, string>;
  /** How `motion: reduced` turns the agent's animations off (for the fixture's notes); absent when the agent has no setting for it. */
  readonly motion?: string;
  /** Launch arguments beyond the adapter's: permissions, trust, motion. */
  args(ws: Workspace, options: LaunchOptions): string[];
  /** Identifies a flag of `args` and `model`, so a launch the bridge asked for keeps its own (`-c name=…` → `-c name`). Default: the flag. */
  flagKey?(flag: string, value: string | undefined): string;
  /** Hook events the session has. */
  readonly hookEvents: readonly string[];
  /** Rewrites one record line before scrubbing (drops the agent's own prompt blobs). */
  readonly transform: LineTransform;
  /** Replacements beyond the lab's own (account details, paths the agent derives). */
  scrub?(lab: AgentLab, ws: Workspace): readonly ScrubRule[];
  /** Pattern replacements (account plans and balances the agent shows). */
  readonly patterns?: readonly ScrubPattern[];
  /** The configuration files a model or mode picker could write, in the isolated home. */
  configFiles(lab: AgentLab): string[];
  /** Lines of those files that change by themselves (trust answers, counters). */
  readonly configNoise?: RegExp;
  /** Where a custom slash command file goes. */
  commandFile(lab: AgentLab, ws: Workspace, name: string): string;
  /** Whether the input box takes text (no dialog in the way). */
  ready(screen: string): boolean;
  /** The agent's native session id in a hook payload. */
  nativeId(payload: Record<string, unknown>): string | undefined;
  /** Before a client creates a session: the bridge's ids during a recording are the replay's; an agent that refuses an id it saw before forgets it here. */
  beforeCreate?(r: Run): void;
  /** Adds the MCP server for this run: launch arguments, or configuration (undone with `r.onCleanup`). */
  mcp(r: Run, server: { command: string; args: string[] }): string[];
  /** Leaves the agent its normal way; resolves once the process exited. */
  exit(r: Run, session: string): Promise<void>;
  /** First-run chores in a scratch workspace, not recorded (trusting hooks once, onboarding). */
  warmup?(r: Run): Promise<void>;
  /**
   * The user's global configuration, hidden from every agent in the sandbox:
   * directories made empty and files made empty (relative to the real home,
   * or absolute).
   */
  readonly hide: { readonly dirs: readonly string[]; readonly files: readonly string[] };
  /** The user's global instruction files (relative to the real home, or absolute): no line of them may reach a recording. */
  readonly instructions: readonly string[];
  readonly dialect: Dialect;
}

/** The default export of `adapters/<agent>/test/record.ts`. */
export type RecordFactory = (kit: RecordKit) => RecordProfile;
