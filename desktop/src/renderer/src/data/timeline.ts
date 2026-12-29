// A session's ABP timeline (SessionSnapshot) as the session page draws it: the conversation's turns, the
// card waiting on you, the working line and the error, in the shapes the page was built on (transcript.ts).
// Pure: the device names and the streamed text come in. Each message you (or a task, or another session)
// sent starts a turn on screen; what the agent did after it, up to the next one, belongs to that turn.

import {
  type Session as AbpSession,
  type Capabilities,
  capabilityParams,
  type Interaction,
  interactionOpen,
  type PendingInput,
  type SessionSnapshot,
  type SessionStatus,
  supports,
} from "@agent-bridge/protocol";
import type { ServiceSwitchReceipt } from "@cove/backend/ops";
import { agentPlan } from "../background/projection";
import type { Work } from "../background/state";
import type { Transcript, Turn } from "../conversation";
import { configItemOf } from "./config-pills";
import { cardOf } from "./interaction-card";
import { interruptTurnOf } from "./interrupts";
import type { Launch } from "./launch";
import type { InputActions, Outgoing } from "./outbox";
import type { Creation } from "./peers";
import { withPending } from "./pending-inputs";
import { stepChecklistOf } from "./step-checklist";
import { switchLines } from "./switches";
import { tailError } from "./timeline-error";
import { turnsOf } from "./timeline-turns";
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
  readonly recallAll?: boolean;
  readonly queueJoinsTurn?: boolean;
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

/** Rewind removes the target itself. Keep all intervening turns up to the next confirmed prompt. */
export function historyActions(turnIds: readonly string[] | undefined, turns: readonly Turn[], caps: SessionCaps | undefined, working: boolean) {
  const confirmed = (i: number) => (turnIds ? !!turnIds[i] : !!turns[i] && !turns[i].sending && !turns[i].unsent);
  const lastConfirmed = turns.findLastIndex((_, i) => confirmed(i));
  const targets: (number | undefined)[] = [];
  if (!working && (caps?.rewind ?? true)) {
    let next: number | undefined;
    for (let i = lastConfirmed; i >= 0; i--) {
      const turn = turns[i];
      if (!turn || !confirmed(i)) continue;
      targets[i] = next;
      if (turnIds ? turn.startsWithPrompt : !turn.auto && !turn.wake && turn.from.kind !== "letter") next = i;
    }
  }
  return {
    rewindTo: (i: number) => targets[i],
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
    recallAll: capabilityParams(caps, "session.queue", 1)?.recall === "all",
    queueJoinsTurn: capabilityParams(caps, "session.queue", 1)?.joins === "tool_boundary",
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

function pendingCard(card: Interaction, snapshot: SessionSnapshot, work: Work | undefined, cwd?: string) {
  const pending = cardOf(card, snapshot, cwd);
  if (work && pending?.kind === "plan" && card.subagent) pending.markdown = agentPlan(work, card) ?? card.prompt;
  return pending;
}

/** The session page's conversation out of a snapshot of the session. */
export function timelineOf(snapshot: SessionSnapshot, ctx: TimelineContext, status?: SessionStatus): Timeline {
  const { session } = snapshot;
  const card = ctx.writable === false ? undefined : snapshot.interactions.find((i) => interactionOpen(i.state) && cardOf(i, snapshot) !== undefined);
  const error = tailError({
    state: session.state,
    archived: session.archived_at !== undefined,
    waiting: snapshot.interactions.some((i) => interactionOpen(i.state)),
    turns: snapshot.turns,
    items: snapshot.items,
  });
  const { turns: baseTurns, turnIds, working, work, asyncQuestions, abpTurns, openTurns } = turnsOf(snapshot, ctx, card, error, status);
  const config = (session.config ?? []).map(configItemOf);
  const { turns, pendingInputs, deliveredWork } = withPending(snapshot, ctx, baseTurns, turnIds, status);
  const switchFailures = switchLines(snapshot, turns, config, ctx.switches, ctx.inputSwitches);

  const pending = card && pendingCard(card, snapshot, work, ctx.cwd);
  const blocked = card || session.state.error || session.state.startup_blocked || session.state.activity === "waiting" || turns.at(-1)?.unsent;
  const step = blocked ? undefined : working?.item ? working : (deliveredWork ?? working);
  const rewound = [...snapshot.items].reverse().find((i) => i.body.type === "boundary" && "kind" in i.body && i.body.kind === "rewind");
  const goal = session.extras?.find(({ key, status, text }) => key === "goal" && status !== "completed" && status !== "done" && status !== "cleared" && text.trim() !== "");
  const steps = stepChecklistOf(snapshot, abpTurns, openTurns);
  const transcript: Transcript = {
    turns,
    ...(switchFailures.length && { switchFailures }),
    ...(pending ? { pending } : {}),
    ...(steps ? { steps } : {}),
    ...(asyncQuestions.length > 0 ? { asyncQuestions } : {}),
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
