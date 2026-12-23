import { diffExample } from "@design/fixtures/diff-example.js";
import transcriptsEn from "@design/fixtures/transcripts.en.json";
import transcripts from "@design/fixtures/transcripts.json";
import { workOf } from "./background/state";
import { backgroundTranscript } from "./background/transcript";
import type { Plan, Transcript } from "./conversation";
import { unscoped } from "./data/view";
import type { Agent, Lang, Session } from "./shared";

/** The sample conversations (design/fixtures/transcripts*.json). The product gets these from the hub. */

export type {
  AsyncMessageInfo,
  AsyncQuestionItem,
  AsyncReplyState,
  Attachment,
  Block,
  Card,
  Change,
  Plan,
  ProcessItem,
  Question,
  Receipt,
  Scope,
  SessionError,
  SteeredMessage,
  Step,
  StepChecklist,
  TodoItem,
  Tool,
  Transcript,
  Turn,
  TurnEntry,
} from "./conversation";

interface Doc {
  flow: Transcript;
  /** A reply full of folders and full paths (design/files.md §6). */
  paths: Transcript;
  process: Transcript;
  dialog: Extract<import("./conversation").Card, { kind: "dialog" }>;
  sessions: Record<string, Transcript>;
  terminals: Record<Agent, string[]>;
  commands: { name: string; desc: string; interactive?: boolean }[];
}

const DOCS = { zh: transcripts as Doc, en: transcriptsEn as Doc } satisfies Record<Lang, Doc>;

/**
 * A session's conversation. Sessions the sample has none for (the worst data, new sessions) get their
 * title as the first message; one waiting on you without a card asks to run a test command.
 */
export function transcriptOf(session: Session, lang: Lang): Transcript {
  // A domain's session (its id scoped by the hub): the conversation comes over ABP with the session page (D2).
  if (unscoped(session.id)) return { turns: [] };
  const background = workOf(session.id);
  if (background) return backgroundTranscript(background);
  if (new URLSearchParams(location.search).get("diff") === session.id) return diffExample(session);
  const found = DOCS[lang].sessions[session.id];
  if (new URLSearchParams(location.search).get("process") === session.id) return DOCS[lang].process;
  if (new URLSearchParams(location.search).get("flow") === session.id) return DOCS[lang].flow;
  if (new URLSearchParams(location.search).get("paths") === session.id) return DOCS[lang].paths;
  if (found && session.phase === "asking" && new URLSearchParams(location.search).get("blocked") === session.id) return { turns: found.turns, startupBlocked: true };
  if (found && session.phase === "asking" && new URLSearchParams(location.search).get("terminalAnswer") === session.id) {
    const { title, prompt } = DOCS[lang].dialog;
    return { ...found, pending: { kind: "terminal", subject: "dialog", title, prompt } };
  }
  if (found && session.phase === "asking" && new URLSearchParams(location.search).get("dialog") === session.id) return { ...found, pending: DOCS[lang].dialog };
  if (found) return found;
  return {
    turns: [{ from: { kind: "you", device: "Mac", at: session.since }, text: session.title, live: session.phase === "running" }],
    ...(session.phase === "asking" ? { pending: { kind: "permission", command: "bun test", cwd: `~/code/${session.repo}`, reason: "" } } : {}),
  };
}

/** The plan waiting for approval: the last plan block in the conversation. */
export function latestPlan(transcript: Transcript): Plan | undefined {
  if (transcript.pending?.kind === "plan" && transcript.pending.markdown) return { title: transcript.pending.title, markdown: transcript.pending.markdown };
  for (const turn of [...transcript.turns].reverse()) {
    const block = [...(turn.reply ?? [])].reverse().find((b): b is { plan: Plan } => "plan" in b);
    if (block) return block.plan;
  }
  return undefined;
}

/** The agent's own terminal screen for the terminal face; `{prompt}` becomes the first message. */
/** The agent's sample screen, filled in with this session's first message, folder (`cwd`) and branch. */
export function terminalOf(session: Session, lang: Lang, cwd: string): string[] {
  // A domain's session: its screen streams from the node's terminal with the session page (D2).
  if (unscoped(session.id)) return [];
  const first = transcriptOf(session, lang).turns.find((t) => t.from.kind !== "letter")?.text ?? session.title;
  return DOCS[lang].terminals[session.agent].map((line) => line.replace("{prompt}", first).replace("{cwd}", cwd).replace("{branch}", session.branch));
}

export function commandsOf(lang: Lang) {
  return DOCS[lang].commands;
}
