// What a session's conversation is made of, as the session page draws it: the turns, the card waiting on
// you, the working line. The samples are written in it (transcript.ts) and so is the hub's timeline
// (data/timeline.ts). Types only.

import type { InteractionCancelReason } from "@cove/backend/ops";
import type { Change } from "@design/fixtures/diffs.js";
import type { FormField } from "@design/fixtures/form.js";
import type { TodoItem, Step as ToolStep } from "@design/fixtures/tools.js";

/** A tool call and what it opens to (design/fixtures/tools.js, components §6 tool row details). */
export type { TodoItem, Tool } from "@design/fixtures/tools.js";
export interface Step extends ToolStep {
  /** Stable ABP item id so expansion state survives parallel updates and older-page prepends. */
  id?: string;
  source?: { session: string; epoch: number; item: string; rev: number };
  background?: string;
  agentCard?: boolean;
  /** The original ABP kind can differ from the renderer used to show the details. */
  kind?: string;
  failed?: boolean;
  waiting?: boolean;
  /** An in-flight tool call shown in place with live shimmer, elapsed clock and expandable output. */
  running?: boolean;
  /** When the running tool call started (for its inline elapsed timer). */
  since?: string;
  /** Streaming text on a thinking summary or running step. */
  live?: boolean;
}
/** A single process item (tool call, thinking summary/block, commentary, or created session). */
export type ProcessItem = Step | { tool: "commentary"; id?: string; text: string; live?: boolean };
/** A user message steered into an already-running turn, rendered at its true chronological position. */
export interface SteeredMessage {
  id: string;
  from: Turn["from"];
  text: string;
  attachments?: Attachment[];
}
export interface AsyncQuestionItem {
  readonly title: string;
  readonly options?: readonly string[];
}
export type AsyncReplyState = "queued" | "sending" | "answered" | "unconfirmed" | "failed" | "retryInQueue";
export interface AsyncMessageInfo {
  readonly itemId: string;
  readonly text: string;
  readonly questions?: readonly AsyncQuestionItem[];
  readonly replyState?: AsyncReplyState;
}
/** One item inside a turn, preserved in real chronological order (`pos`). */
export type TurnEntry =
  | { kind: "process"; item: ProcessItem }
  /** `notice`: a line of the agent's program, not something the agent says. */
  | { kind: "reply"; id?: string; block: Block; live?: boolean; async?: AsyncMessageInfo; notice?: true }
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "user"; message: SteeredMessage };
/** A plan the agent wrote (Markdown); `revised` when a later version replaced it after you asked for changes. */
export interface Plan {
  title: string;
  markdown: string;
  revised?: boolean;
}
/** A piece of the agent's reply: its Markdown as written (drawn by md/Markdown.tsx), a plan, or an error card. */
export type Block = { md: string } | { plan: Plan } | { error: SessionError };
export type { Change };
/** A file sent with a message: images show as thumbnails, other files as a block with the size. `url` only for ones picked in this window. */
export interface Attachment {
  name: string;
  size: number;
  image?: boolean;
  url?: string;
  ref?: string;
  mime?: string;
  hubId?: string;
  /** Text for the browser sample, where Quick Look is unavailable. */
  previewText?: string;
}
export interface Turn {
  events?: import("./data/event-delivery").DeliveredEvent[];
  wake?: { source?: string; key?: string; text?: string };
  switched?: { model: string; at: string };
  /** Which turn it is whatever loads above it (in the App: its first item, or the input it shows); the samples' go by their place. */
  key?: string;
  /**
   * You (from a device: its name, and in the App its id on the hub, which says whether it is this one),
   * a letter another session sent, or a scheduled task's message.
   */
  from: { kind: "you"; device: string; deviceId?: string; at: string } | { kind: "letter"; session: string; at: string } | { kind: "task"; task: string; at: string };
  text: string;
  /** The agent started it on its own (or went on after compacting): no message of yours heads it. */
  auto?: boolean;
  /** The first visible item of the confirmed ABP turn was a prompt. */
  startsWithPrompt?: boolean;
  attachments?: Attachment[];
  /** The agent's own commands that leave a line rather than a message: /compact, /clear, /goal. */
  command?: "compact" | "clear" | "goal";
  steps?: ProcessItem[];
  /** True chronological entries for ABP turns (process items, receipts, steered messages, replies, errors). */
  entries?: TurnEntry[];
  /** True only when the turn reached a real terminal state with no open interactions. */
  terminal?: boolean;
  /** It came to its own end: not stopped, failed or unconfirmed. */
  completed?: boolean;
  /** Seconds the turn took; set only when the turn is terminal. */
  took?: number;
  reply?: Block[];
  changes?: Change[];
  /** The turn in progress: its steps stay open and `stream` is the reply arriving. */
  live?: boolean;
  /** An accepted prompt still being delivered into the agent, shown directly in the conversation. */
  sending?: boolean;
  stream?: string;
  /** What another session's agent did to this one during the turn (changed a setting, answered, stopped it). */
  ops?: { session: string; at: string; what: string }[];
  /** Delivery failed or is unconfirmed. A revision identifies an input already held by the bridge. */
  unsent?: { code: string; id?: string; detail?: string; revision?: number; canRetry?: boolean; retrying?: boolean };
  /** How an interrupt ended it (flows §4): “This turn was interrupted”, or “Couldn't confirm the interrupt” when the agent could not say. */
  stopped?: "interrupted" | "unconfirmed";
  /** Terminal failed turn without an inline error item or matching tail error card; shown outside the process fold. */
  turnFailed?: SessionError;
  /** The cards answered during the turn, one line each (components §6 receipts). */
  receipts?: Receipt[];
}

/** A card's answer as its receipt says it: what was decided, where, when (components §6 the receipt's source). */
export interface Receipt {
  /** The card it settled (its interaction): one receipt per card. */
  id: string;
  what:
    | { kind: "allowedOnce" }
    | { kind: "allowedScope"; scope: string }
    | { kind: "denied"; note?: string }
    | { kind: "answered"; choice: string }
    | { kind: "answeredInTerminal" }
    /** A question set answered: each question and what was answered (`answer` absent when skipped, masked when secret). */
    | { kind: "questions"; rows: { id: string; question: string; answer?: string }[] }
    | { kind: "notAnswered" }
    | { kind: "filled"; title: string }
    | { kind: "changesRequested" }
    | { kind: "cancelled"; reason?: InteractionCancelReason };
  /** A device (by name; `notification` when answered from one), another session's agent, the terminal, the agent itself, a timeout; `unknown` names none. */
  by:
    | { kind: "device"; device: string; notification: boolean }
    | { kind: "otherDevice" }
    | { kind: "session"; session: string }
    | { kind: "terminal" }
    | { kind: "agent" }
    | { kind: "timeout" }
    | { kind: "unknown" };
  at: string;
}
/**
 * Why the agent stopped (states.md §1): `code` picks the sentence (`errors.<code>` in camelCase); `detail`
 * is what the details show, verbatim. Neither the code nor the detail goes into the sentence.
 */
export interface SessionError {
  code: string;
  detail: string[];
}
export interface Question {
  /** ABP question id, when coming from a hub. */
  id?: string;
  /** A short name for the question (receipts, progress). */
  header: string;
  question: string;
  options: { id?: string; label: string; desc?: string; recommended?: boolean }[];
  multi?: boolean;
  /** An “Other” row that turns into a text box; with no options the question is just that box. */
  free?: boolean;
  /** The answer is typed into a masked box. */
  secret?: boolean;
}
/** A wider permission the agent offers (“More scope”); `persists` ones are written to the config. */
export interface Scope {
  /** ABP option id, when coming from a hub. */
  id?: string;
  label: string;
  persists: boolean;
}
export type Card =
  | { kind: "terminal"; subject: "dialog" | "permission" | "question" | "form" | "plan"; title: string; prompt: string }
  | { kind: "dialog"; title: string; prompt: string; selected?: string; options: { id: string; label: string; persists: boolean }[] }
  | { kind: "permission"; command: string; cwd: string; reason: string; scopes?: Scope[] }
  /** `skip`: a question of several can be skipped on its own; otherwise each needs an answer, or × for none. */
  | { kind: "question"; questions: Question[]; skip?: boolean }
  | { kind: "plan"; title: string; markdown?: string; options: { id: string; label: string }[] }
  | { kind: "form"; title: string; prompt?: string; fields: FormField[] };
export interface SwitchFailure {
  id: string;
  input: string;
  model: string;
  previous?: string;
  reason: string;
  before: number;
}
export interface StepChecklist {
  readonly itemId: string;
  readonly turnId?: string;
  readonly entries: readonly TodoItem[];
  readonly completed: number;
  readonly total: number;
  readonly currentIndex: number;
  readonly currentTitle: string;
}
export interface Transcript {
  switchFailures?: SwitchFailure[];
  turns: Turn[];
  pending?: Card;
  /** Latest active step checklist docked above the composer, independent of pagination and plan approval. */
  steps?: StepChecklist | undefined;
  /** Unsettled non-blocking async questions from `delivery: "async"` agent messages. */
  asyncQuestions?: readonly AsyncMessageInfo[] | undefined;
  startupBlocked?: boolean;
  working?: { kind: string; object?: string; since: string; item?: string };
  error?: SessionError;
  /** The permission mode the session runs in, when the sample says (another session may have changed it). */
  mode?: "ask" | "edits" | "plan" | "bypass";
  /** The active goal above the composer. */
  goal?: { text: string } | undefined;
  /** A fork: the session it was forked from (its turns up to the fork point are copied here). */
  forked?: string;
  /** Rewound: when the turn it went back to was sent; later turns are gone. */
  rewound?: string;
}
