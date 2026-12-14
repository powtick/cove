// The tool kind belongs to the timeline. The viewer (command, diff, files, MCP...) may differ.
import type { Item, SessionSnapshot, SessionStatus } from "@agent-bridge/protocol";
import { interactionOpen, knownItemBody } from "@agent-bridge/protocol";
import { agentOf } from "../../../shared/agents";
import type { Step, Transcript, Turn } from "../conversation";
import { awaitingPrompt, type Launch } from "./launch";
import { type Body, contentOf, field } from "./steps";

type Entry = NonNullable<Turn["steps"]>[number];
type GroupKind = "read" | "search" | "fetch" | "web_search";
type Working = NonNullable<Transcript["working"]>;

export const failedStep = (s: Step) => s.failed || s.error !== undefined || (s.exit ?? 0) !== 0;
const pinned = (s: Entry) => s.tool !== "commentary" && (s.agentCard || s.waiting || failedStep(s));

function mergeKind(s: Entry): GroupKind | undefined {
  if (s.tool === "commentary" || pinned(s)) return;
  const kind = s.kind ?? s.tool;
  if (kind === "read" || kind === "search" || kind === "fetch" || kind === "web_search") return kind;
}

export type ProcessRow = { at: number; step: Entry; group?: GroupKind; count: number };
export type ProcessSection = { at: number; fixed: boolean; rows: ProcessRow[] };

/** Split at each always-visible step, so folding the other sections never moves or clones it. */
export function sections(steps: readonly Entry[]): ProcessSection[] {
  const result: ProcessSection[] = [];
  for (const [at, step] of steps.entries()) {
    if (step.tool !== "commentary" && step.current) continue;
    const fixed = !!pinned(step);
    let section = result.at(-1);
    if (!section || section.fixed !== fixed) {
      section = { at, fixed, rows: [] };
      result.push(section);
    }
    const prev = section.rows.at(-1);
    const group = mergeKind(step);
    if (group && prev && prev.group === group && prev.at + prev.count === at) prev.count++;
    else section.rows.push({ at, step, count: 1, ...(group && { group }) });
  }
  return result;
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

function objectOf(call: Body<"tool_call">): string | undefined {
  switch (call.kind) {
    case "read":
    case "edit":
    case "move":
    case "delete": {
      const path = call.locations?.[0]?.path.path ?? contentOf(call.content, "diff")?.path.path ?? field(call.input, "path") ?? field(call.input, "file_path");
      return path?.split(/[\\/]/).at(-1);
    }
    case "execute":
      return contentOf(call.content, "command")?.command ?? field(call.input, "command");
    case "fetch":
      return field(call.input, "url");
    case "search":
    case "web_search":
      return field(call.input, "query") ?? field(call.input, "pattern");
    default:
      return undefined;
  }
}

/** Choose a single active step. The session clock is a fallback only when a step has no timestamp. */
export function currentStep(snapshot: SessionSnapshot, items: readonly Item[], waiting: ReturnType<typeof awaitingInteraction>, status?: SessionStatus, launch?: Launch): Working | undefined {
  const { state, agent } = snapshot.session;
  if (state.startup_blocked || state.error || state.activity === "waiting") return;
  if (launch?.pending) return launch.step;
  const activeTurns = new Set(snapshot.turns.filter((turn) => turn.status === "running").map((turn) => turn.id));
  // A running turn's items can precede the activity patch. A turn alone does not confirm delivery.
  if (activeTurns.size && state.presence === "live") {
    const current = activeStep(items, activeTurns, waiting);
    if (current) return current;
  }
  if (awaitingPrompt(snapshot.session, status)) return launch?.step ?? { kind: "starting", object: agentOf(agent.id), since: state.since };
  if (state.activity === "working") return { kind: "other", since: status?.activity_detail?.since ?? state.since };
}

function activeStep(items: readonly Item[], activeTurns: ReadonlySet<string>, waiting: ReturnType<typeof awaitingInteraction>): Working | undefined {
  let prompt: string | undefined;
  let last = true;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || !activeTurns.has(item.turn)) continue;
    const body = knownItemBody(item.body);
    if (last && body?.type === "reasoning" && body.duration_ms === undefined) return { kind: "think", since: item.created_at, item: item.id };
    if (last && body?.type === "user_message") prompt = item.created_at;
    last = false;
    if (body?.type !== "tool_call" || body.status !== "running" || waiting(item, body) || body.error !== undefined) continue;
    const object = objectOf(body)?.replace(/\s+/g, " ").trim();
    return { kind: body.kind, ...(object && { object }), since: body.started_at ?? item.created_at, item: item.id };
  }
  // A delivered prompt starts the thinking clock. A steer must not hide a running tool.
  if (prompt) return { kind: "think", since: prompt };
}
