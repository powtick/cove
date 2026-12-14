// Project one subscription. Items, interactions and tools are addressed by id, including across levels.
import { type Interaction, type Item, knownItemBody, type SessionSnapshot, type Turn as SourceTurn } from "@agent-bridge/protocol";
import { BackgroundIndex } from "@design/fixtures/background.js";
import type { Step, Turn } from "../conversation";
import type { Creation } from "../data/peers";
import type { Body } from "../data/steps";
import { STRINGS } from "../shared";
import type { Work } from "./state";

/** Anchor before splitting the timeline: the preceding item's owner gets the creation, exactly once. */
export function createdAfter(items: readonly Item[], created: readonly Creation[] = []) {
  const anchors = new Map<string, string[]>();
  if (!created.length) return anchors;
  let next = 0;
  for (const [i, item] of items.entries()) {
    const until = items[i + 1]?.created_at;
    while (next < created.length) {
      const row = created[next];
      if (!row || (until && Date.parse(row.at) >= Date.parse(until))) break;
      next++;
      if (!i && Date.parse(row.at) < Date.parse(item.created_at)) continue;
      const list = anchors.get(item.id);
      if (list) list.push(row.id);
      else anchors.set(item.id, [row.id]);
    }
  }
  return anchors;
}

export function addCreations(steps: NonNullable<Turn["steps"]>, ids?: readonly string[]) {
  for (const session of ids ?? []) steps.push({ tool: "create", label: "", session });
}

export function sessionWork(
  snapshot: SessionSnapshot,
  items: Item[],
  pending: Interaction | undefined,
  created: Map<string, string[]>,
  { session, streams, writable }: { session: string; writable: boolean; streams: Readonly<Record<string, string>> | undefined },
): Work | undefined {
  const { state, capabilities } = snapshot.session;
  if (
    !state.background &&
    !state.subagents?.length &&
    !pending?.subagent &&
    !snapshot.turns.some((t) => t.wake) &&
    !items.some((i) => i.parent || (i.body.type === "tool_call" && "subagent" in i.body))
  )
    return;
  const data = { session, capabilities, items, interactions: pending ? [pending] : [], state };
  const work = new BackgroundIndex(data, STRINGS.en.background.fallbackName) as Work;
  work.readOnly = !writable;
  work.epoch = snapshot.cursor.epoch;
  work.created = created;
  if (streams) work.streams = streams;
  return work;
}

export function ownerOf(item: Item, work?: Work) {
  return (item.parent && work?.calls.get(item.parent)) || (item.actor.kind === "subagent" ? item.actor.id : undefined);
}

export function backgroundStep(work: Work | undefined, step: Step, item: Item, body: Body<"tool_call">): Step {
  const id = work?.calls.get(item.id) ?? body.subagent?.id;
  const entry = id && work?.byId.get(id);
  if (!entry) return step;
  return { ...step, background: entry.id, agentCard: entry.group === "agent", ...(entry.failed && { failed: true }) };
}

export function wakeLine(work: Work | undefined, source: SourceTurn): Turn["wake"] {
  const wake = work?.wake(source);
  if (wake?.source && wake.key) return { source: wake.source.id, key: wake.key };
  if (wake?.text) return { text: wake.text };
}

/** Never attach the main conversation's plan to an agent whose launch is outside loaded history. */
export function agentPlan(work: Work, request: Interaction): string | undefined {
  if (request.subject?.plan) return request.subject.plan;
  for (let i = work.items.length - 1; i >= 0; i--) {
    const item = work.items[i];
    if (!item || item.turn !== request.turn || ownerOf(item, work) !== request.subagent?.id) continue;
    const body = knownItemBody(item.body);
    if (body?.type === "plan_document") return body.text;
  }
}
