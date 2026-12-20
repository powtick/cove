// Turn assembly from ABP items for `timeline.ts`: builds chronological entries, receipts, steered user messages,
// async message annotations, unphased mid-turn narration classification, and terminal turn failure markers.

import { type Turn as AbpTurn, type Interaction, type Item, interactionOpen, type KnownItemBody, knownItemBody, type SessionSnapshot, type SessionStatus, supports } from "@agent-bridge/protocol";
import { CoveActorSchema, letterText } from "@cove/backend/ops";
import { addCreations, backgroundStep, createdAfter, sessionWork, wakeLine } from "../background/projection";
import type { Work } from "../background/state";
import type { AsyncMessageInfo, AsyncReplyState, Block, ProcessItem, Receipt, SessionError, SteeredMessage, Step, Turn, TurnEntry } from "../conversation";
import { asyncAllowsReply, asyncReplyStatesOf } from "./async-replies";
import { commandLine } from "./command-line";
import { awaitingInteraction, currentStep } from "./process";
import { receiptOf } from "./receipts";
import { type Body, lines, stepOf } from "./steps";
import type { TimelineContext } from "./timeline";
import { sessionErrorOf } from "./timeline-error";
import { scoped } from "./view";

/** Who a message on screen is from: you on a device, a scheduled task, or another session. */
function fromOf(item: Item, message: Body<"user_message">, ctx: TimelineContext, fallback: { device: string; deviceId?: string }): Turn["from"] {
  const at = item.created_at;
  const cove = item.ext?._cove;
  const actor = CoveActorSchema.safeParse(typeof cove === "object" && cove !== null && !Array.isArray(cove) ? cove.from : undefined);
  if (actor.success && actor.data.kind === "task") return { kind: "task", task: actor.data.task, at };
  if (actor.success && actor.data.kind === "agent") return { kind: "letter", session: scoped(ctx.hubId, actor.data.session), at };
  if (message.origin === "agent" && message.from?.session) return { kind: "letter", session: scoped(ctx.hubId, message.from.session), at };
  if (actor.success && actor.data.kind === "device") return { kind: "you", device: ctx.deviceName(actor.data.device), deviceId: scoped(ctx.hubId, actor.data.device), at };
  return { kind: "you", ...fallback, at };
}

/** The line an item of the agent's own leaves: the context compacted, or cleared. */
function agentCommandOf(body: KnownItemBody): "compact" | "clear" | undefined {
  if (body.type === "compaction") return "compact";
  return body.type === "boundary" && body.kind === "clear" ? "clear" : undefined;
}

type DraftEntry =
  | { kind: "process"; item: ProcessItem }
  | { kind: "reply"; id?: string; block: Block; live?: boolean; unphased?: boolean; async?: AsyncMessageInfo }
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "user"; message: SteeredMessage };

/** A turn on screen being built from the items after one message. */
interface Draft {
  turn: Turn;
  abp: string;
  /** Every ABP turn its items came in (where the cards answered meanwhile leave their receipts). */
  turns: Set<string>;
  /** All entries in real ABP item chronological order (`pos`). */
  entries: DraftEntry[];
  /** Thinking the record gives no length for: it lasts until the next thing the agent did. */
  thinking?: { step: Step; at: string } | undefined;
}

const msBetween = (from: string, to: string): number => Math.max(0, Date.parse(to) - Date.parse(from));

/** A new draft for the turn on screen that `item` starts. */
const draftOf = (turn: Turn, item: Pick<Item, "turn" | "id">): Draft => ({ turn: { key: item.id, ...turn }, abp: item.turn, turns: new Set([item.turn]), entries: [] });

function stoppedOf(abp: AbpTurn | undefined, ctx: TimelineContext): Pick<Turn, "stopped"> {
  if (abp?.status === "interrupted") return { stopped: "interrupted" };
  return abp?.status === "unknown" && ctx.interruptedHere?.(abp.id) ? { stopped: "unconfirmed" } : {};
}

/** True only when the ABP turn reached a terminal state and has no open interactions. */
function isTurnTerminal(abp: AbpTurn | undefined, turns: ReadonlySet<string>, openTurns: ReadonlySet<string>): boolean {
  if (!abp) return false;
  for (const id of turns) if (openTurns.has(id)) return false;
  if (abp.status === "completed" || abp.status === "interrupted" || abp.status === "failed") return true;
  return abp.status === "unknown" && abp.ended_at !== undefined;
}

function streamedText(stored: string, stream: string | undefined): string {
  if (!stream) return stored;
  return stored ? `${stored}${stream}` : stream;
}

function finalizeEntries(draftEntries: readonly DraftEntry[]) {
  const lastProcess = draftEntries.findLastIndex((e) => e.kind === "process");
  const entries: TurnEntry[] = [];
  const steps: ProcessItem[] = [];
  const reply: Block[] = [];
  const receipts: Receipt[] = [];
  for (const [i, entry] of draftEntries.entries()) {
    if (entry.kind === "reply" && entry.unphased && i < lastProcess && "md" in entry.block) {
      const commentary: ProcessItem = { tool: "commentary", ...(entry.id ? { id: entry.id } : {}), text: entry.block.md, ...(entry.live ? { live: true } : {}) };
      entries.push({ kind: "process", item: commentary });
      steps.push(commentary);
      continue;
    }
    if (entry.kind === "process") {
      entries.push(entry);
      steps.push(entry.item);
    } else if (entry.kind === "reply") {
      const { unphased: _u, ...clean } = entry;
      entries.push(clean);
      reply.push(entry.block);
    } else if (entry.kind === "receipt") {
      entries.push(entry);
      receipts.push(entry.receipt);
    } else {
      entries.push(entry);
    }
  }
  return { entries, steps, reply, receipts };
}

function turnDurationMs(abp: AbpTurn | undefined, lastItem: Item | undefined): number | undefined {
  if (!abp) return undefined;
  if (abp.duration_ms !== undefined) return abp.duration_ms;
  const end = abp.ended_at ?? lastItem?.updated_at ?? lastItem?.created_at;
  return end ? msBetween(abp.started_at, end) : undefined;
}

function sameError(a: SessionError, b: SessionError | undefined): boolean {
  if (!b) return false;
  const aMsg = a.detail[0] ?? "";
  const bMsg = b.detail[0] ?? "";
  return aMsg || bMsg ? aMsg === bMsg : a.code === b.code;
}

function turnFailedOf(abp: AbpTurn | undefined, terminal: boolean, reply: readonly Block[], tail: SessionError | undefined, isLast: boolean): SessionError | undefined {
  if (!terminal || abp?.status !== "failed") return undefined;
  if (reply.some((block) => "error" in block)) return undefined;
  if (tail && !abp.error && isLast) return undefined;
  const err: SessionError = abp.error ? sessionErrorOf(abp.error) : { code: "", detail: [] };
  if (tail && sameError(err, tail)) return undefined;
  return err;
}

function settle(d: Draft, opts: { abp: AbpTurn | undefined; openTurns: ReadonlySet<string>; ctx: TimelineContext; lastItem: Item | undefined; tail: SessionError | undefined; isLast: boolean }): Turn {
  const { abp, openTurns, ctx, lastItem, tail, isLast } = opts;
  const terminal = isTurnTerminal(abp, d.turns, openTurns);
  if (d.thinking) {
    if (terminal && abp?.ended_at) d.thinking.step.ms = msBetween(d.thinking.at, abp.ended_at);
    else if (!terminal) {
      d.thinking.step.running = true;
      d.thinking.step.since = d.thinking.at;
    }
  }
  const took = terminal ? turnDurationMs(abp, lastItem) : undefined;
  const { entries, steps, reply, receipts } = finalizeEntries(d.entries);
  const turnFailed = turnFailedOf(abp, terminal, reply, tail, isLast);
  return {
    ...d.turn,
    terminal,
    ...(entries.length > 0 ? { entries } : {}),
    ...(steps.length > 0 ? { steps } : {}),
    ...(reply.length > 0 ? { reply } : {}),
    ...(receipts.length > 0 ? { receipts } : {}),
    ...(turnFailed ? { turnFailed } : {}),
    ...(!terminal ? { live: true } : took === undefined ? {} : { took: Math.max(0, Math.round(took / 1000)) }),
    ...stoppedOf(abp, ctx),
  };
}

interface AddItemDeps {
  source: Step["source"];
  waiting: ReturnType<typeof awaitingInteraction>;
  work: Work | undefined;
  interactions: ReadonlyMap<string, Interaction>;
  emittedInteractions: Set<string>;
  asyncReplies: ReadonlyMap<string, AsyncReplyState>;
  asyncQuestions: AsyncMessageInfo[];
  ctx: TimelineContext;
}

function addToolCall(d: Draft, body: Body<"tool_call">, item: Item, deps: AddItemDeps, stream?: string): void {
  const isWaiting = deps.waiting(item, body);
  const isRunning = body.status === "running" && !isWaiting && body.error === undefined;
  const base = stepOf(body, deps.source, item.id, stream);
  const step = backgroundStep(
    deps.work,
    {
      ...base,
      ...(isWaiting && { waiting: true }),
      ...(isRunning && !deps.work?.calls.has(item.id) && { running: true, since: body.started_at ?? item.created_at }),
    },
    item,
    body,
  );
  d.entries.push({ kind: "process", item: step });
}

function addAgentMessage(d: Draft, body: Body<"agent_message">, item: Item, deps: AddItemDeps, stream?: string): void {
  const text = streamedText(body.text, stream);
  const live = !item.final || Boolean(stream);
  if (body.delivery === "async") {
    const replyState = deps.asyncReplies.get(item.id);
    const questions = body.questions?.length ? body.questions.map((q) => (q.options ? { title: q.title, options: q.options } : { title: q.title })) : undefined;
    const info: AsyncMessageInfo = {
      itemId: item.id,
      text,
      ...(questions ? { questions } : {}),
      ...(replyState ? { replyState } : {}),
    };
    if (questions && asyncAllowsReply(replyState)) deps.asyncQuestions.push(info);
    d.entries.push({ kind: "reply", id: item.id, block: { md: text }, ...(live ? { live: true } : {}), async: info });
    return;
  }
  if (body.phase === "commentary") {
    d.entries.push({ kind: "process", item: { tool: "commentary", id: item.id, text, ...(live ? { live: true } : {}) } });
    return;
  }
  d.entries.push({
    kind: "reply",
    id: item.id,
    block: { md: text },
    ...(live ? { live: true } : {}),
    ...(body.phase === undefined ? { unphased: true } : {}),
  });
}

function addReasoning(d: Draft, body: Body<"reasoning">, item: Item, stream?: string): void {
  const text = streamedText(body.text ?? "", stream);
  const live = !item.final || Boolean(stream);
  const step: Step = {
    id: item.id,
    tool: "think",
    label: "",
    thinking: text,
    ...(body.summary ? { summary: true } : {}),
    ...(live ? { live: true } : {}),
    ...(body.duration_ms === undefined ? {} : { ms: body.duration_ms }),
  };
  d.entries.push({ kind: "process", item: step });
  if (body.duration_ms === undefined) d.thinking = { step, at: item.created_at };
}

/** What an item adds to the turn on screen it falls in. */
function addItem(d: Draft, body: KnownItemBody, item: Item, deps: AddItemDeps, stream?: string): void {
  if (d.thinking) d.thinking.step.ms = msBetween(d.thinking.at, item.created_at);
  d.thinking = undefined;
  switch (body.type) {
    case "tool_call":
      addToolCall(d, body, item, deps, stream);
      return;
    case "reasoning":
      addReasoning(d, body, item, stream);
      return;
    case "agent_message":
      addAgentMessage(d, body, item, deps, stream);
      return;
    case "plan_document":
      d.entries.push({
        kind: "reply",
        id: item.id,
        block: {
          plan: { title: lines(body.text)[0]?.replace(/^#+\s*/, "") ?? "", markdown: body.text, ...(body.status === "superseded" || body.status === "rejected" ? { revised: true } : {}) },
        },
      });
      return;
    case "notice":
      d.entries.push({ kind: "reply", id: item.id, block: { md: body.text } });
      return;
    case "error":
      d.entries.push({ kind: "reply", id: item.id, block: { error: sessionErrorOf(body) } });
      return;
    case "interaction": {
      deps.emittedInteractions.add(body.interaction);
      const interaction = deps.interactions.get(body.interaction);
      const receipt = interaction ? receiptOf(interaction, deps.ctx) : undefined;
      if (receipt) d.entries.push({ kind: "receipt", receipt });
      return;
    }
    default:
      return;
  }
}

/** Who sent a message that does not say: the device the session runs on (by its id when the hub knows the device under it). */
function hostDevice(snapshot: SessionSnapshot, ctx: TimelineContext): { device: string; deviceId?: string } {
  const host = snapshot.session.host;
  if (!host) return { device: "" };
  const byId = ctx.deviceName(host.id);
  return byId ? { device: byId, deviceId: scoped(ctx.hubId, host.id) } : { device: ctx.deviceName(host.name ?? "") };
}

/** The receipts of the cards settled in each turn on screen that had no timeline `interaction` item. */
function receiptsInto(drafts: readonly Draft[], snapshot: SessionSnapshot, ctx: TimelineContext, emitted: ReadonlySet<string>): void {
  const settled = [...snapshot.interactions].sort((a, b) => (a.resolution?.at ?? "").localeCompare(b.resolution?.at ?? ""));
  for (const interaction of settled) {
    if (emitted.has(interaction.id)) continue;
    const receipt = receiptOf(interaction, ctx);
    const draft = drafts.findLast((d) => d.turns.has(interaction.turn));
    if (receipt && draft) draft.entries.push({ kind: "receipt", receipt });
  }
}

/** The turn on screen a message starts: who sent it, what, with which files; a /compact, /clear or /goal is its line. */
function messageTurn(item: Item, body: Body<"user_message">, ctx: TimelineContext, sessionDevice: { device: string; deviceId?: string }): Turn {
  const text = letterText(body.text, item.ext);
  const from = fromOf(item, body, ctx, sessionDevice);
  const attachments = (body.attachments ?? []).map((a) => ({
    name: a.name ?? "",
    size: 0,
    ...(a.kind === "image" ? { image: true } : {}),
    ...(a.ref ? { ref: a.ref, hubId: ctx.hubId } : {}),
    ...(a.mime ? { mime: a.mime } : {}),
  }));
  return {
    ...(body.input_id ? { key: `input:${body.input_id}` } : {}),
    from,
    ...(from.kind === "you" && body.delivery !== "steer" ? commandLine(text) : { text }),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

type ScreenTurn = { draft: Draft; last: Item | undefined };

/** A startup interaction can be a system turn with no timeline items at all. Only materialize it on its own page. */
function includeDialogTurns(done: ScreenTurn[], snapshot: SessionSnapshot, turns: ReadonlyMap<string, AbpTurn>, ctx: TimelineContext): void {
  for (const i of snapshot.interactions) {
    if ((i.kind !== "dialog" && i.answerable.includes("client")) || !receiptOf(i, ctx)) continue;
    const source = turns.get(i.turn);
    if (!source || done.some(({ draft }) => draft.turns.has(source.id))) continue;
    const draft = draftOf({ auto: true, from: { kind: "you", device: "", at: source.started_at }, text: "" }, { id: `dialog:${source.id}`, turn: source.id });
    const next = done.findIndex((entry) => (turns.get(entry.draft.abp)?.pos ?? Infinity) > source.pos);
    done.splice(next < 0 ? done.length : next, 0, { draft, last: undefined });
  }
}

function pushCreations(draft: Draft, ids?: readonly string[]): void {
  if (!ids?.length) return;
  const createdSteps: ProcessItem[] = [];
  addCreations(createdSteps, ids);
  for (const s of createdSteps) draft.entries.push({ kind: "process", item: s });
}

function isSteeredInTurn(body: KnownItemBody, item: Item, current: ScreenTurn | undefined): body is Body<"user_message"> {
  return body.type === "user_message" && body.delivery === "steer" && Boolean(current?.draft.turns.has(item.turn));
}

function turnStarter(
  item: Item,
  body: KnownItemBody,
  current: ScreenTurn | undefined,
  deps: { abpTurns: ReadonlyMap<string, AbpTurn>; started: Set<string>; work: Work | undefined; ctx: TimelineContext; sessionDevice: { device: string; deviceId?: string } },
): Turn | undefined {
  const source = deps.abpTurns.get(item.turn);
  const first = !deps.started.has(item.turn);
  deps.started.add(item.turn);
  if (body.type === "user_message") {
    const turn = messageTurn(item, body, deps.ctx, deps.sessionDevice);
    turn.startsWithPrompt = first && !source?.wake && body.delivery !== "steer" && body.origin !== "agent" && body.origin !== "system" && turn.from.kind !== "letter";
    return turn;
  }
  if (!source?.wake || current?.draft.turns.has(item.turn)) return undefined;
  const wake = wakeLine(deps.work, source);
  return wake ? { auto: true, wake, from: { kind: "you", ...deps.sessionDevice, at: source.started_at }, text: "" } : undefined;
}

interface TurnLoopDeps {
  started: Set<string>;
  abpTurns: ReadonlyMap<string, AbpTurn>;
  interactions: ReadonlyMap<string, Interaction>;
  emittedInteractions: Set<string>;
  asyncReplies: ReadonlyMap<string, AsyncReplyState>;
  asyncQuestions: AsyncMessageInfo[];
  created: ReadonlyMap<string, string[]>;
  content: { session: string; epoch: number } | undefined;
  work: Work | undefined;
  waiting: ReturnType<typeof awaitingInteraction>;
  ctx: TimelineContext;
  sessionDevice: { device: string; deviceId?: string };
  done: ScreenTurn[];
}

function appendTimelineItem(current: ScreenTurn | undefined, item: Item, deps: TurnLoopDeps): ScreenTurn | undefined {
  const body = knownItemBody(item.body);
  if (!body) return current;
  if (current && isSteeredInTurn(body, item, current)) {
    const steered = messageTurn(item, body, deps.ctx, deps.sessionDevice);
    current.draft.entries.push({
      kind: "user",
      message: { id: item.id, from: steered.from, text: steered.text, ...(steered.attachments ? { attachments: steered.attachments } : {}) },
    });
    current.last = item;
    return current;
  }
  const start = turnStarter(item, body, current, deps);
  let active = current;
  if (start) {
    if (active) deps.done.push(active);
    active = { draft: draftOf(start, item), last: item };
  }
  const command = agentCommandOf(body);
  if (command) {
    if (active?.draft.turn.command === command) return active;
    if (active) deps.done.push(active);
    deps.done.push({ draft: draftOf({ from: { kind: "you", ...deps.sessionDevice, at: item.created_at }, text: "", command }, item), last: item });
    return undefined;
  }
  active ??= { draft: { ...draftOf({ from: { kind: "you", ...deps.sessionDevice, at: item.created_at }, text: "", auto: true }, item), turns: new Set() }, last: undefined };
  active.draft.turns.add(item.turn);
  const source = deps.content && { ...deps.content, item: item.id, rev: item.rev };
  addItem(
    active.draft,
    body,
    item,
    {
      source,
      work: deps.work,
      waiting: deps.waiting,
      interactions: deps.interactions,
      emittedInteractions: deps.emittedInteractions,
      asyncReplies: deps.asyncReplies,
      asyncQuestions: deps.asyncQuestions,
      ctx: deps.ctx,
    },
    deps.ctx.streams?.[item.id],
  );
  pushCreations(active.draft, deps.created.get(item.id));
  active.last = item;
  return active;
}

/** The turns on screen: one per message sent, with what the agent did until the next. */
export function turnsOf(snapshot: SessionSnapshot, ctx: TimelineContext, card: Interaction | undefined, tail: SessionError | undefined, status?: SessionStatus) {
  const abpTurns = new Map(snapshot.turns.map((t) => [t.id, t]));
  const interactions = new Map(snapshot.interactions.map((i) => [i.id, i]));
  const openTurns = new Set(snapshot.interactions.filter((i) => interactionOpen(i.state)).map((i) => i.turn));
  const emittedInteractions = new Set<string>();
  const asyncReplies = asyncReplyStatesOf(snapshot);
  const asyncQuestions: AsyncMessageInfo[] = [];
  const visible = snapshot.items.filter((i) => !i.hidden).sort((a, b) => a.pos - b.pos);
  const created = createdAfter(visible, ctx.created);
  const session = scoped(ctx.hubId, snapshot.session.id);
  const content = supports(snapshot.session.capabilities, "item.full_content", 1) ? { session, epoch: snapshot.cursor.epoch } : undefined;
  const work = sessionWork(snapshot, visible, card, created, { session, streams: ctx.streams, writable: ctx.writable ?? true });
  const items = visible.filter((i) => !i.parent && i.actor.kind !== "subagent");
  const waiting = awaitingInteraction(snapshot);
  const working = currentStep(snapshot, items, waiting, { status, launch: ctx.launch, streams: ctx.streams });
  const sessionDevice = hostDevice(snapshot, ctx);
  const done: ScreenTurn[] = [];
  const deps: TurnLoopDeps = { abpTurns, started: new Set(), interactions, emittedInteractions, asyncReplies, asyncQuestions, created, content, work, waiting, ctx, sessionDevice, done };
  let current: ScreenTurn | undefined;
  for (const item of items) current = appendTimelineItem(current, item, deps);
  if (current) done.push(current);
  includeDialogTurns(done, snapshot, abpTurns, ctx);
  receiptsInto(
    done.map(({ draft }) => draft),
    snapshot,
    ctx,
    emittedInteractions,
  );
  return {
    working,
    work,
    asyncQuestions,
    abpTurns,
    openTurns,
    turns: done.map(({ draft, last }, i) => settle(draft, { abp: abpTurns.get(last?.turn ?? draft.abp), openTurns, ctx, lastItem: last, tail, isLast: i === done.length - 1 })),
    turnIds: done.map(({ draft }) => draft.abp),
  };
}
