// Process items in chronological order. Every tool call keeps its own row; running calls update in place.
import type { Item, SessionSnapshot, SessionStatus } from "@agent-bridge/protocol";
import { interactionOpen, knownItemBody } from "@agent-bridge/protocol";
import { agentOf } from "../../../shared/agents";
import type { ProcessItem, Step, Transcript } from "../conversation";
import { awaitingPrompt, type Launch } from "./launch";
import type { Body } from "./steps";

type Working = NonNullable<Transcript["working"]>;

export const failedStep = (s: Step) => s.failed || s.error !== undefined || (s.exit ?? 0) !== 0;

/** Still-actionable items that remain visible even after a turn folds into "Worked for …". */
export const pinnedStep = (s: ProcessItem) => s.tool !== "commentary" && Boolean(s.agentCard || s.waiting);

export type ProcessRow = { at: number; step: ProcessItem };
export type ProcessSection = { at: number; fixed: boolean; rows: ProcessRow[] };

/** Split at each always-visible step without merging consecutive tool calls or hiding running calls. */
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
