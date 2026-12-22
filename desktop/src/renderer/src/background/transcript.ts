import { type Item, knownItemBody, supports } from "@agent-bridge/protocol";
import type { Transcript, Turn } from "../conversation";
import { cardOf } from "../data/interaction-card";
import { field, msBetween, stepOf, thoughtStep } from "../data/steps";
import { sessionErrorOf, tailError } from "../data/timeline-error";
import { addCreations, backgroundStep, ownerOf, wakeLine } from "./projection";
import type { Entry, SampleWork, Work } from "./state";

function message(at: string, text: string, key: string): Turn {
  return { key, from: { kind: "you", at, device: "" }, text, steps: [], reply: [] };
}

/** Thinking the record gives no length for lasts until the agent's next item, or its end. */
function endThought(turn: Turn, at: string | undefined) {
  const step = turn.steps?.at(-1);
  if (step?.tool !== "think" || !step.running) return;
  step.running = false;
  if (step.since && at) step.ms = msBetween(step.since, at);
}

/** The same steps, process text and Markdown for a session and each level of its agents. */
function append(turn: Turn, work: Work, item: Item) {
  const b = knownItemBody(item.body);
  if (!b) return;
  endThought(turn, item.created_at);
  if (b.type === "agent_message") {
    const text = work.streams?.[item.id] ?? b.text;
    if (b.phase === "commentary") turn.steps?.push({ tool: "commentary", text });
    else turn.reply?.push({ md: text });
  }
  if (b.type === "reasoning") {
    const step = thoughtStep(b, item, work.streams?.[item.id]);
    turn.steps?.push(step.ms === undefined ? { ...step, running: true, since: item.created_at } : step);
  }
  if (b.type === "error") {
    turn.reply?.push({ error: sessionErrorOf(b) });
    return;
  }
  if (b.type !== "tool_call") return;
  const source = work.epoch !== undefined && supports(work.capabilities, "item.full_content", 1) ? { session: work.session, epoch: work.epoch, item: item.id, rev: item.rev } : undefined;
  const isRunning = b.status === "running" && b.error === undefined;
  turn.steps?.push(
    backgroundStep(work, { ...stepOf(b, source, item.id, work.streams?.[item.id]), ...(isRunning && !work.calls.has(item.id) && { running: true, since: b.started_at ?? item.created_at }) }, item, b),
  );
}

export function backgroundTranscript(work: SampleWork): Transcript {
  const { goal } = work.sample;
  const turns = work.sample.turns.map((source) => {
    const turn = message(source.started_at, "", source.id);
    turn.auto = true;
    for (const item of work.items) {
      if (item.parent || item.actor.kind === "subagent" || item.turn !== source.id || item.hidden) continue;
      const b = knownItemBody(item.body);
      if (b?.type === "user_message") {
        turn.text = b.text;
        turn.auto = false;
      } else append(turn, work, item);
    }
    const wake = turn.auto && wakeLine(work, source);
    if (wake) turn.wake = wake;
    if (source.duration_ms !== undefined && turn.steps?.length) turn.took = source.duration_ms / 1000;
    return turn;
  });
  const r = work.pending;
  const pending = r && cardOf(r, { items: work.items }, field(r.subject?.input, "cwd"));
  if (pending?.kind === "plan" && r) pending.markdown = r.subject?.plan ?? r.prompt;
  const error = tailError({ state: work.state, waiting: !!r, turns: work.sample.turns, items: work.items });
  return { turns, ...(pending && { pending }), ...(error && { error }), ...(goal && { goal: { text: goal } }) };
}

export function thread(work: Work, agent: Entry) {
  const { launch } = agent;
  const call = launch && knownItemBody(launch.body);
  const prompt = call?.type === "tool_call" ? field(call.input, "prompt") : undefined;
  let current = message(agent.started_at ?? launch?.created_at ?? work.state.since, prompt ?? launch?.fallback ?? "", agent.id);
  const turns = [current];
  for (const item of work.items) {
    if (item.hidden || ownerOf(item, work) !== agent.id) continue;
    const body = knownItemBody(item.body);
    if (body?.type === "user_message") {
      endThought(current, item.created_at);
      current = message(item.created_at, body.text, item.id);
      turns.push(current);
    } else append(current, work, item);
    if (current.steps) addCreations(current.steps, work.created?.get(item.id));
  }
  if (!agent.active) endThought(current, agent.ended_at);
  if (agent.result && !current.reply?.some((b) => "md" in b && b.md === agent.result)) current.reply?.push({ md: agent.result });
  if (agent.duration_ms !== undefined && current.steps?.length) current.took = agent.duration_ms / 1000;
  return turns;
}
