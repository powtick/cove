// A session's ABP timeline (SessionSnapshot) as the session page draws it: the conversation's turns, the
// card waiting on you, the working line and the error, in the shapes the page was built on (transcript.ts).
// Pure: the device names and the streamed text come in. Each message you (or a task, or another session)
// sent starts a turn on screen; what the agent did after it, up to the next one, belongs to that turn.

import {
  type Session as AbpSession,
  type Turn as AbpTurn,
  type Capabilities,
  capabilityParams,
  type Interaction,
  type Item,
  interactionOpen,
  type KnownItemBody,
  knownItemBody,
  type PendingInput,
  type SessionSnapshot,
  type SessionStatus,
  supports,
} from "@agent-bridge/protocol";
import { CoveActorSchema, letterText, type ServiceSwitchReceipt } from "@cove/backend/ops";
import { addCreations, agentPlan, backgroundStep, createdAfter, sessionWork, wakeLine } from "../background/projection";
import type { Work } from "../background/state";
import type { Block, Step, Transcript, Turn } from "../conversation";
import { configItemOf } from "./config-pills";
import { cardOf } from "./interaction-card";
import { interruptTurnOf } from "./interrupts";
import type { Launch } from "./launch";
import type { InputActions, Outgoing } from "./outbox";
import type { Creation } from "./peers";
import { withPending } from "./pending-inputs";
import { awaitingInteraction, currentStep } from "./process";
import { receiptOf } from "./receipts";
import { type Body, lines, stepOf } from "./steps";
import { switchLines } from "./switches";
import { sessionErrorOf, tailError } from "./timeline-error";
import { scoped } from "./view";

export interface TimelineContext {
  /** An archived session or an unavailable feed keeps its history but cannot issue background commands. */
  readonly writable?: boolean;
  readonly switches?: readonly ServiceSwitchReceipt[];
  readonly inputSwitches?: readonly ServiceSwitchReceipt[] | undefined;
  readonly launch?: Launch | undefined;
  readonly hubId: string;
  /** A device's name, by its id on that hub. */
  readonly deviceName: (id: string) => string;
  /** Where the session runs, when the timeline does not say (a card's folder). */
  readonly cwd?: string;
  /** Text still arriving, by item id (`stream.delta@1`). */
  readonly streams?: Readonly<Record<string, string>>;
  /** Whether this device asked to interrupt that ABP turn: only then does an unknown ending read “Couldn't confirm the interrupt”. */
  readonly interruptedHere?: (turn: string) => boolean;
  /** What was sent from here that the hub does not have (data/outbox.ts): after the conversation, until it does. */
  readonly outgoing?: readonly Outgoing[];
  readonly inputActions?: InputActions | undefined;
  /** The sessions this one's agent created, oldest first (data/peers.ts): a line each in the turn it happened in. */
  readonly created?: readonly Creation[];
}

/** View-level capability flags derived from ABP session capabilities (keeps components protocol-free). */
export interface SessionCaps {
  readonly steer: boolean;
  readonly queue?: boolean;
  readonly queueEdit: boolean;
  readonly attach: boolean;
  readonly attachImages: boolean;
  readonly attachFiles: boolean;
  readonly imageFormats: readonly string[];
  readonly imageMaxBytes: number | undefined;
  readonly maxAttachments: number | undefined;
  readonly interrupt: boolean;
  readonly commands: boolean;
  readonly rewind: boolean;
  readonly fork: boolean;
  /** From an earlier turn, not only the latest one (`at_turn`). */
  readonly forkEarlier: boolean;
}

/** Pending messages may sit between confirmed turns. Sample conversations use their own indices. */
export function historyActions(turnIds: readonly string[] | undefined, last: number, caps: SessionCaps | undefined, working: boolean) {
  const lastConfirmed = turnIds ? turnIds.findLastIndex((id) => id !== "") : last;
  const confirmed = (i: number) => !turnIds || !!turnIds[i];
  return {
    canRewind: (i: number) => confirmed(i) && (caps?.rewind ?? true) && i < lastConfirmed && !working,
    canFork: (i: number) => confirmed(i) && (!caps || (caps.fork && (caps.forkEarlier || i === lastConfirmed))),
  };
}

/** View-level config option for dynamic capsules (model, effort, mode, ...). */
export interface SessionConfigChoice {
  readonly fullAccess?: boolean;
  readonly efforts?: readonly string[];
  readonly value: string;
  readonly label?: string;
}

export interface SessionConfigItem {
  readonly id: string;
  readonly category: string;
  readonly label: string;
  readonly value?: string;
  readonly settable: boolean;
  readonly choices: readonly SessionConfigChoice[];
}

/** View-level queued/pending input row for the composer. */
export type QueuedItem = {
  readonly id: string;
  readonly text: string;
  readonly fileCount: number;
} & ({ readonly raw: PendingInput } | { readonly local: Outgoing });

/** The page's conversation, and what its actions need to name on the hub. */
export interface Timeline {
  readonly work: Work | undefined;
  readonly transcript: Transcript;
  /** The ABP turn each turn on screen began in (rewind and fork name it). */
  readonly turnIds: readonly string[];
  /** The interaction behind `transcript.pending`. */
  readonly card: Interaction | undefined;
  /** Capability flags advertised by this session snapshot. */
  readonly caps: SessionCaps;
  /** Current configurable options reported by the session (model, effort, mode, ...). */
  readonly config: readonly SessionConfigItem[];
  /** Pending/queued inputs tracked by the bridge for this session. */
  readonly pendingInputs: readonly QueuedItem[];
  readonly queuePaused: AbpSession["queue_paused"];
  readonly promptBlocked: PromptBlock | undefined;
  /** The ABP turn running now (also while it waits on a card), which an interrupt names. */
  readonly runningTurn: string | undefined;
}

function sessionCapsOf(caps: Capabilities): SessionCaps {
  const att = capabilityParams(caps, "input.attachments", 1);
  const attachImages = att ? att.images !== false : false;
  const attachFiles = att ? att.files !== false : false;
  const formats = Array.isArray(att?.image_formats) ? att.image_formats.filter((x): x is string => typeof x === "string") : [];
  const imageMaxBytes = typeof att?.image_max_bytes === "number" ? att.image_max_bytes : undefined;
  const maxAttachments = typeof att?.max_count === "number" ? att.max_count : undefined;
  return {
    steer: supports(caps, "session.steering", 1),
    queue: supports(caps, "session.queue", 1),
    queueEdit: supports(caps, "session.queue_edit", 1),
    attach: att !== undefined && (attachImages || attachFiles),
    attachImages,
    attachFiles,
    imageFormats: formats,
    imageMaxBytes,
    maxAttachments,
    interrupt: supports(caps, "session.interrupt", 1),
    commands: supports(caps, "session.commands", 1),
    rewind: supports(caps, "session.rewind", 1),
    fork: supports(caps, "session.fork", 1),
    forkEarlier: capabilityParams(caps, "session.fork", 1)?.at_turn === true,
  };
}

export type PromptBlock = "version_unknown" | "untested_version" | "unsupported_version" | "read_only";

/** A capability withheld at run time disables sending, not the history or the chat face. */
export function promptBlockOf(session: AbpSession): PromptBlock | undefined {
  if (supports(session.capabilities, "session.prompt", 1)) return undefined;
  const reasons = session.withheld?.find((c) => c.capability === "session.prompt@1")?.reasons ?? [];
  if (reasons.includes("version_unknown")) return "version_unknown";
  if (reasons.includes("untested_version")) return "untested_version";
  if (reasons.includes("unsupported_version")) return "unsupported_version";
  return "read_only";
}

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

const COMMANDS = { "/compact": "compact", "/clear": "clear", "/goal": "goal" } as const;

function commandOf(text: string): Turn["command"] | undefined {
  const word = text.trim().split(/\s+/)[0] ?? "";
  return word in COMMANDS ? COMMANDS[word as keyof typeof COMMANDS] : undefined;
}

/** The line an item of the agent's own leaves: the context compacted, or cleared. */
function agentCommandOf(body: KnownItemBody): "compact" | "clear" | undefined {
  if (body.type === "compaction") return "compact";
  return body.type === "boundary" && body.kind === "clear" ? "clear" : undefined;
}

/** A turn on screen being built from the items after one message. */
interface Draft {
  turn: Turn;
  abp: string;
  /** Every ABP turn its items came in (where the cards answered meanwhile leave their receipts). */
  turns: Set<string>;
  /** Its tool calls and its thinking, in the order they came. */
  steps: NonNullable<Turn["steps"]>;
  reply: Block[];
  /** Thinking the record gives no length for: it lasts until the next thing the agent did. */
  thinking?: { step: Step; at: string } | undefined;
}

const msBetween = (from: string, to: string): number => Math.max(0, Date.parse(to) - Date.parse(from));

/** A new draft for the turn on screen that `item` starts. */
const draftOf = (turn: Turn, item: Pick<Item, "turn" | "id">): Draft => ({ turn: { key: item.id, ...turn }, abp: item.turn, turns: new Set([item.turn]), steps: [], reply: [] });

function stoppedOf(abp: AbpTurn | undefined, ctx: TimelineContext): Pick<Turn, "stopped"> {
  if (abp?.status === "interrupted") return { stopped: "interrupted" };
  return abp?.status === "unknown" && ctx.interruptedHere?.(abp.id) ? { stopped: "unconfirmed" } : {};
}

function settle(d: Draft, abp: AbpTurn | undefined, ctx: TimelineContext, lastItem: Item | undefined): Turn {
  const running = abp?.status === "running";
  // Thinking last in a turn that ended lasted until it ended; in one still going, it goes on (“Thinking”).
  if (d.thinking && !running && abp?.ended_at) d.thinking.step.ms = msBetween(d.thinking.at, abp.ended_at);
  const end = abp?.ended_at ?? lastItem?.updated_at ?? lastItem?.created_at;
  const took = abp?.duration_ms ?? (abp && end ? msBetween(abp.started_at, end) : undefined);
  const last = lastItem && knownItemBody(lastItem.body);
  const commentary = last?.type === "agent_message" && last.phase === "commentary";
  const stream = running && !commentary && lastItem ? ctx.streams?.[lastItem.id] : undefined;
  return {
    ...d.turn,
    ...(d.steps.length > 0 ? { steps: d.steps } : {}),
    ...(d.reply.length > 0 ? { reply: d.reply } : {}),
    ...(running ? { live: true } : took === undefined ? {} : { took: Math.max(0, Math.round(took / 1000)) }),
    ...stoppedOf(abp, ctx),
    ...(stream ? { stream } : {}),
  };
}

/** What an item adds to the turn on screen it falls in. */
function addItem(
  d: Draft,
  body: KnownItemBody,
  item: Item,
  { waiting, current, work, source }: { source: Step["source"]; waiting: ReturnType<typeof awaitingInteraction>; current: boolean; work: Work | undefined },
  stream?: string,
): void {
  if (d.thinking) d.thinking.step.ms = msBetween(d.thinking.at, item.created_at);
  d.thinking = undefined;
  switch (body.type) {
    case "tool_call":
      d.steps.push(backgroundStep(work, { ...stepOf(body, source), ...(waiting(item, body) && { waiting: true }), ...(current && !work?.calls.has(item.id) && { current }) }, item, body));
      return;
    case "reasoning": {
      const step: Step = { tool: "think", label: "", ...(current && { current }), thinking: body.text ?? "", ...(body.duration_ms === undefined ? {} : { ms: body.duration_ms }) };
      d.steps.push(step);
      if (body.duration_ms === undefined) d.thinking = { step, at: item.created_at };
      return;
    }
    case "agent_message":
      if (body.phase === "commentary") d.steps.push({ tool: "commentary", text: stream ?? body.text, ...(stream ? { live: true } : {}) });
      else d.reply.push({ md: body.text });
      return;
    case "plan_document":
      d.reply.push({
        plan: { title: lines(body.text)[0]?.replace(/^#+\s*/, "") ?? "", markdown: body.text, ...(body.status === "superseded" || body.status === "rejected" ? { revised: true } : {}) },
      });
      return;
    case "notice":
      d.reply.push({ md: body.text });
      return;
    case "error":
      d.reply.push({ error: sessionErrorOf(body) });
      return;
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

/**
 * The receipts of the cards settled in each turn on screen, in the order they were settled. One whose turn
 * is not on screen (an older page not read yet) waits for it rather than landing in another turn.
 */
function receiptsInto(drafts: readonly Draft[], snapshot: SessionSnapshot, ctx: TimelineContext): void {
  const settled = [...snapshot.interactions].sort((a, b) => (a.resolution?.at ?? "").localeCompare(b.resolution?.at ?? ""));
  for (const interaction of settled) {
    const receipt = receiptOf(interaction, ctx);
    const draft = drafts.findLast((d) => d.turns.has(interaction.turn));
    if (receipt && draft) draft.turn.receipts = [...(draft.turn.receipts ?? []), receipt];
  }
}

/** The turn on screen a message starts: who sent it, what, with which files; a /compact, /clear or /goal is its line. */
function messageTurn(item: Item, body: Body<"user_message">, ctx: TimelineContext, sessionDevice: { device: string; deviceId?: string }): Turn {
  // A letter is drawn as it was written: the envelope the hub wraps it in for the agent goes (agent-comms.md).
  // Wrapped, a letter that reads "/compact" reached the agent as text, not as its command.
  const text = letterText(body.text, item.ext);
  const command = commandOf(body.text);
  const attachments = (body.attachments ?? []).map((a) => ({
    name: a.name ?? "",
    size: 0,
    ...(a.kind === "image" ? { image: true } : {}),
    ...(a.ref ? { ref: a.ref, hubId: ctx.hubId } : {}),
    ...(a.mime ? { mime: a.mime } : {}),
  }));
  return {
    ...(body.input_id ? { key: `input:${body.input_id}` } : {}),
    from: fromOf(item, body, ctx, sessionDevice),
    text,
    ...(command ? { command } : {}),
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

/** The turns on screen: one per message sent, with what the agent did until the next. */
function turnsOf(snapshot: SessionSnapshot, ctx: TimelineContext, card: Interaction | undefined, status?: SessionStatus) {
  const abpTurns = new Map(snapshot.turns.map((t) => [t.id, t]));
  const visible = snapshot.items.filter((i) => !i.hidden).sort((a, b) => a.pos - b.pos);
  const created = createdAfter(visible, ctx.created);
  const session = scoped(ctx.hubId, snapshot.session.id);
  const content = supports(snapshot.session.capabilities, "item.full_content", 1) ? { session, epoch: snapshot.cursor.epoch } : undefined;
  const work = sessionWork(snapshot, visible, card, created, { session, streams: ctx.streams, writable: ctx.writable ?? true });
  const items = visible.filter((i) => !i.parent && i.actor.kind !== "subagent");
  const waiting = awaitingInteraction(snapshot);
  const working = currentStep(snapshot, items, waiting, status, ctx.launch);
  const sessionDevice = hostDevice(snapshot, ctx);
  const done: ScreenTurn[] = [];
  function startOf(item: Item, body: KnownItemBody, current: ScreenTurn | undefined): Turn | undefined {
    if (body.type === "user_message") return messageTurn(item, body, ctx, sessionDevice);
    const source = abpTurns.get(item.turn);
    if (!source?.wake || current?.draft.turns.has(item.turn)) return;
    const wake = wakeLine(work, source);
    if (wake) return { auto: true, wake, from: { kind: "you", ...sessionDevice, at: source.started_at }, text: "" };
  }
  let current: ScreenTurn | undefined;
  for (const item of items) {
    const creations = created.get(item.id);
    const body = knownItemBody(item.body);
    if (!body) continue;
    const start = startOf(item, body, current);
    if (start) {
      if (current) done.push(current);
      current = { draft: draftOf(start, item), last: item };
    }
    const command = agentCommandOf(body);
    if (command) {
      // The /compact or /clear sent already drew the line; one the agent did on its own draws its own.
      if (current?.draft.turn.command === command) continue;
      if (current) done.push(current);
      done.push({ draft: draftOf({ from: { kind: "you", ...sessionDevice, at: item.created_at }, text: "", command }, item), last: item });
      current = undefined;
      continue;
    }
    // What the agent did before any message on screen (it started on its own): a turn of its own.
    current ??= { draft: { ...draftOf({ from: { kind: "you", ...sessionDevice, at: item.created_at }, text: "", auto: true }, item), turns: new Set() }, last: undefined };
    current.draft.turns.add(item.turn);
    const source = content && { ...content, item: item.id, rev: item.rev };
    addItem(current.draft, body, item, { source, work, waiting, current: working?.item === item.id }, ctx.streams?.[item.id]);
    addCreations(current.draft.steps, creations);
    current.last = item;
  }
  if (current) done.push(current);
  includeDialogTurns(done, snapshot, abpTurns, ctx);
  receiptsInto(
    done.map(({ draft }) => draft),
    snapshot,
    ctx,
  );
  // A turn on screen is running while the ABP turn of its last item is.
  return {
    working,
    work,
    turns: done.map(({ draft, last }) => settle(draft, abpTurns.get(last?.turn ?? draft.abp), ctx, last)),
    turnIds: done.map(({ draft }) => draft.abp),
  };
}

function pendingCard(card: Interaction, snapshot: SessionSnapshot, work: Work | undefined, cwd?: string) {
  const pending = cardOf(card, snapshot, cwd);
  if (work && pending?.kind === "plan" && card.subagent) pending.markdown = agentPlan(work, card) ?? card.prompt;
  return pending;
}

/** The session page's conversation out of a snapshot of the session. */
export function timelineOf(snapshot: SessionSnapshot, ctx: TimelineContext, status?: SessionStatus): Timeline {
  const { session } = snapshot;
  const card = ctx.writable === false ? undefined : snapshot.interactions.find((i) => interactionOpen(i.state) && cardOf(i, snapshot) !== undefined);
  const { turns: baseTurns, turnIds, working, work } = turnsOf(snapshot, ctx, card, status);
  const config = (session.config ?? []).map(configItemOf);
  const { turns, pendingInputs, deliveredWork } = withPending(snapshot, ctx, baseTurns, turnIds, status);
  const switchFailures = switchLines(snapshot, turns, config, ctx.switches, ctx.inputSwitches);

  const pending = card && pendingCard(card, snapshot, work, ctx.cwd);
  const blocked = card || session.state.error || session.state.startup_blocked || session.state.activity === "waiting" || turns.at(-1)?.unsent;
  const step = blocked ? undefined : working?.item ? working : (deliveredWork ?? working);
  const rewound = [...snapshot.items].reverse().find((i) => i.body.type === "boundary" && "kind" in i.body && i.body.kind === "rewind");
  const goal = session.extras?.find(({ key, status, text }) => key === "goal" && status !== "completed" && status !== "done" && status !== "cleared" && text.trim() !== "");
  const error = tailError({
    state: session.state,
    archived: session.archived_at !== undefined,
    waiting: snapshot.interactions.some((i) => interactionOpen(i.state)),
    turns: snapshot.turns,
    items: snapshot.items,
  });
  const transcript: Transcript = {
    turns,
    ...(switchFailures.length && { switchFailures }),
    ...(pending ? { pending } : {}),
    ...(session.state.startup_blocked ? { startupBlocked: true } : {}),
    ...(step ? { working: step } : {}),
    ...(error ? { error } : {}),
    ...(goal ? { goal: { text: goal.text } } : {}),
    ...(session.origin?.kind === "fork" && session.origin.from_session ? { forked: scoped(ctx.hubId, session.origin.from_session) } : {}),
    ...(rewound ? { rewound: rewound.created_at } : {}),
  };
  return {
    transcript,
    work,
    turnIds,
    card: pending ? card : undefined,
    caps: sessionCapsOf(session.capabilities),
    config,
    pendingInputs,
    queuePaused: session.queue_paused,
    promptBlocked: promptBlockOf(session),
    runningTurn: interruptTurnOf(session),
  };
}
