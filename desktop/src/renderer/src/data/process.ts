// Process items in chronological order: the tool calls and thinking between two standalone items form a process group
// (components §6); running calls update in place.
import type { Item, SessionSnapshot, SessionStatus } from "@agent-bridge/protocol";
import { interactionOpen, knownItemBody } from "@agent-bridge/protocol";
import { type Translate, workingText } from "@design/strings/format.js";
import { agentOf } from "../../../shared/agents";
import type { ProcessItem, Step, Transcript, TurnEntry } from "../conversation";
import { awaitingPrompt, type Launch } from "./launch";
import type { Body } from "./steps";

type Working = NonNullable<Transcript["working"]>;

export const failedStep = (s: Step) => s.failed || s.error !== undefined || (s.exit ?? 0) !== 0;

/** Still-actionable items that remain visible even after a turn folds into "Worked for …". */
export const pinnedStep = (s: ProcessItem) => s.tool !== "commentary" && Boolean(s.agentCard || s.waiting);

export type ProcessRow = { at: number; step: ProcessItem };
export type ProcessSection = { at: number; fixed: boolean; rows: ProcessRow[] };

/** Split at each always-visible step; `blocksOf` groups the rest. */
export function sections(steps: readonly ProcessItem[]): ProcessSection[] {
  const result: ProcessSection[] = [];
  for (const [at, step] of steps.entries()) {
    const fixed = pinnedStep(step);
    let section = result.at(-1);
    if (!section || section.fixed !== fixed) {
      section = { at, fixed, rows: [] };
      result.push(section);
    }
    section.rows.push({ at, step });
  }
  return result;
}

export type GroupCategory = "read" | "edit" | "run" | "search" | "fetch" | "tool";
export type GroupCount = { category: GroupCategory; n: number };
/** Calls by category in the order each first appeared, and thoughts counted apart. */
export type Tally = { counts: GroupCount[]; thoughts: number };
/** A process group's line (components §6 Process group): every step's tally, and the step it leads with (one still running, else the latest) with the others. */
export type GroupSummary = { all: Tally; beforeCurrent: Tally; current: Step };

/** A run of process items as drawn: a standalone item, or the tool calls and thinking between two standalone items. */
type StepRow = { at: number; step: Step };
export type ProcessBlock = { kind: "item"; row: ProcessRow } | { kind: "group"; first: StepRow; rows: StepRow[]; summary: GroupSummary };

/** Tool calls and thinking join a group; commentary, creations, background work and still-actionable calls stand alone. */
const joinsGroup = (item: ProcessItem): item is Step => item.tool !== "commentary" && item.tool !== "create" && !item.background && !pinnedStep(item);

/** The ABP kind decides the category; samples without one fall back to how the step is drawn. */
function categoryOf(step: Step): GroupCategory {
  if (step.tool === "mcp") return "tool";
  switch (step.kind ?? step.tool) {
    case "read":
      return "read";
    case "edit":
    case "delete":
    case "move":
    case "write":
      return "edit";
    case "execute":
    case "run":
      return "run";
    case "search":
    case "web_search":
      return "search";
    case "fetch":
      return "fetch";
    default:
      return "tool";
  }
}

function tally(steps: readonly Step[]): Tally {
  const counts: GroupCount[] = [];
  let thoughts = 0;
  for (const step of steps) {
    if (step.tool === "think") {
      thoughts++;
      continue;
    }
    const category = categoryOf(step);
    const count = counts.find((c) => c.category === category);
    if (count) count.n++;
    else counts.push({ category, n: 1 });
  }
  return { counts, thoughts };
}

/** The same tally without one of its steps. */
function removing(all: Tally, step: Step): Tally {
  if (step.tool === "think") return { ...all, thoughts: all.thoughts - 1 };
  const category = categoryOf(step);
  return { ...all, counts: all.counts.flatMap((c) => (c.category !== category ? [c] : c.n > 1 ? [{ category, n: c.n - 1 }] : [])) };
}

/** The running turn's latest entry sits in a group: that group's line, not a Working row below, says what happens now. */
export const endsInGroup = (last: TurnEntry | undefined): boolean => last?.kind === "process" && joinsGroup(last.item);

/** Split a fold's items at each standalone item: everything between two of them is one group, however short. */
export function blocksOf(rows: readonly ProcessRow[]): ProcessBlock[] {
  const blocks: ProcessBlock[] = [];
  let pending: StepRow[] = [];
  const flush = () => {
    const first = pending[0];
    const last = pending.at(-1);
    if (!first || !last) return;
    const all = tally(pending.map((r) => r.step));
    // Parallel calls: one still running leads the line even when a later one has finished.
    const current = pending.findLast((r) => r.step.running === true)?.step ?? last.step;
    blocks.push({ kind: "group", first, rows: pending, summary: { all, beforeCurrent: removing(all, current), current } });
    pending = [];
  };
  for (const row of rows) {
    if (joinsGroup(row.step)) pending.push({ at: row.at, step: row.step });
    else {
      flush();
      blocks.push({ kind: "item", row });
    }
  }
  flush();
  return blocks;
}

const GROUP_KEY: Record<GroupCategory, [many: string, one: string]> = {
  read: ["process.group.read", "process.group.readOne"],
  edit: ["process.group.edit", "process.group.editOne"],
  run: ["process.group.run", "process.group.runOne"],
  search: ["process.group.search", "process.group.searchOne"],
  fetch: ["process.group.fetch", "process.group.fetchOne"],
  tool: ["process.group.tool", "process.group.toolOne"],
};

/** “read 5 files, ran 2 commands, thought 3 times”, lower case: a line that starts with it capitalizes it. */
export function groupCounts(t: Translate, tally: Tally): string {
  const parts = tally.counts.map(({ category, n }) => {
    const [many, one] = GROUP_KEY[category];
    return n === 1 ? t(one) : t(many, { n });
  });
  if (tally.thoughts) parts.push(tally.thoughts === 1 ? t("process.group.thoughtOne") : t("process.group.thought", { n: tally.thoughts }));
  return parts.join(t("process.group.sep"));
}

export const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const basename = (path: string | undefined) => path?.split(/[/\\]/).at(-1) || undefined;

/** What a step works on, from its structured input: the command, the file, the query or the URL. */
function objectOf(step: Step): string | undefined {
  switch (step.tool) {
    case "run":
      return step.command;
    case "read":
      return basename(step.files?.[0]?.path);
    case "edit":
    case "write":
      return basename(step.path ?? step.edits?.[0]?.path);
    case "search":
      return step.query;
    case "fetch":
      return typeof step.input?.url === "string" ? step.input.url : undefined;
    default:
      return undefined;
  }
}

const WORKING_KIND: Partial<Record<Step["tool"], string>> = { run: "execute", read: "read", edit: "edit", write: "edit", search: "search", fetch: "fetch", todo: "todo" };

/** A running step as the Working row words it: “Running bun test”, “Reading a.ts”, “Thinking” (components §6 “Working”). */
export function stepProgress(t: Translate, step: Step): string {
  if (step.tool === "think") return t("detail.thinking");
  return workingText(t, { kind: step.kind ?? WORKING_KIND[step.tool] ?? "other", object: objectOf(step) ?? step.label });
}

export function stepFailure(t: Translate, title: string, step: Step): string {
  const reason = step.error?.split("\n").find((line) => line.trim()) ?? (step.exit ? t("tool.exit", { code: step.exit }) : undefined);
  return reason ? t("process.group.failedWith", { title, reason }) : t("process.group.failed", { title });
}

/** An interaction can point at an item id or call id, or the tool can point at the interaction. */
export function awaitingInteraction(snapshot: SessionSnapshot) {
  const ids = new Set<string>();
  const calls = new Set<string>();
  for (const i of snapshot.interactions) {
    if (!interactionOpen(i.state)) continue;
    ids.add(i.id);
    if (i.tool_call) calls.add(i.tool_call);
  }
  return (item: Item, body: Body<"tool_call">) => calls.has(item.id) || calls.has(body.call_id) || (body.interaction !== undefined && ids.has(body.interaction));
}

export interface StepContext {
  readonly status?: SessionStatus | undefined;
  readonly launch?: Launch | undefined;
  readonly streams?: Readonly<Record<string, string>> | undefined;
}

/**
 * Tail working indicator only when no inline running tool call or streaming item is already showing progress
 * (startup, resuming, initial thinking right after a prompt, or a quiet gap between steps).
 */
export function currentStep(snapshot: SessionSnapshot, items: readonly Item[], waiting: ReturnType<typeof awaitingInteraction>, opts: StepContext = {}): Working | undefined {
  const { state, agent } = snapshot.session;
  if (state.startup_blocked || state.error || state.activity === "waiting") return;
  if (opts.launch?.pending) return opts.launch.step;
  const activeTurns = new Set(snapshot.turns.filter((turn) => turn.status === "running").map((turn) => turn.id));
  if (activeTurns.size && state.presence === "live") {
    const inline = tailActivity(items, activeTurns, waiting, opts.streams);
    if (inline === "inline") return undefined;
    if (inline) return inline;
  }
  if (awaitingPrompt(snapshot.session, opts.status)) return opts.launch?.step ?? { kind: "starting", object: agentOf(agent.id), since: state.since };
  if (state.activity === "working") return { kind: "other", since: opts.status?.activity_detail?.since ?? state.since };
}

function isRunningTool(item: Item, body: ReturnType<typeof knownItemBody>, waiting: ReturnType<typeof awaitingInteraction>): boolean {
  return body?.type === "tool_call" && body.status === "running" && !waiting(item, body) && body.error === undefined;
}

function isInlineTail(item: Item, body: ReturnType<typeof knownItemBody>, streams?: Readonly<Record<string, string>>): boolean {
  if (body?.type === "reasoning" && body.duration_ms === undefined) return true;
  return body?.type === "agent_message" && (!item.final || Boolean(streams?.[item.id]));
}

function tailActivity(
  items: readonly Item[],
  activeTurns: ReadonlySet<string>,
  waiting: ReturnType<typeof awaitingInteraction>,
  streams?: Readonly<Record<string, string>>,
): Working | "inline" | undefined {
  let prompt: string | undefined;
  let last = true;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || !activeTurns.has(item.turn)) continue;
    const body = knownItemBody(item.body);
    if (isRunningTool(item, body, waiting)) return "inline";
    if (!last) continue;
    last = false;
    if (isInlineTail(item, body, streams)) return "inline";
    if (body?.type === "user_message") prompt = item.created_at;
  }
  return prompt ? { kind: "think", since: prompt } : undefined;
}
