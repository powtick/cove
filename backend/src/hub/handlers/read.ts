// `_cove/session/read` (docs/architecture/api.md §3.2, agent-comms.md “Reading, waiting and control”): the latest turns come
// from the hosted store's projection, so a session can be read while its node is away; the terminal's visible
// screen is the node's own emulator (`session/screen`), so that part needs the node online.
import { type Item, knownItemBody, type Turn } from "@agent-bridge/protocol";

import type { OpParams, OpResult } from "../../ops/index.js";
import { letterText } from "../../ops/letter.js";
import { ReadScreenSchema } from "../../ops/session.js";
import type { SqlRunner } from "../../platform/db.js";
import { READ_TURNS_DEFAULT } from "../../shared/constants.js";
import { letterDelivery, letterReplies } from "../db/repos/letter.js";
import { type Outcome, ok } from "../outcome.js";
import { sessionSummary } from "../sessions/model.js";
import { waitingPhase } from "../sessions/report-phase.js";
import { type Handled, jsonObject, type NodeDeps } from "./context.js";
import { nodeOutcome } from "./worktrees.js";

/** Turns of a session from the hub's hosted store, newest last, with the items of exactly those turns. */
export interface SessionTurns {
  readonly turns: readonly Turn[];
  readonly items: readonly Item[];
  readonly has_more_before: boolean;
}

/** A session's timeline from the hosted store; `undefined` when nothing has been stored for it. */
export interface SessionReads {
  /**
   * The turns ending before `before` (exclusive; newest when absent), newest last, with their items. Paging keeps
   * `latest` from reading the whole session when its last turn has no answer.
   */
  turns(session: string, limit: number, before?: number): Promise<SessionTurns | undefined>;
}

export interface ReadDeps extends NodeDeps {
  readonly db?: SqlRunner;
  readonly reads: SessionReads;
}

/** Turns read at a time while looking back for the newest turn with a reply. */
const LATEST_SCAN_TURNS = 20;

export async function sessionRead(deps: ReadDeps, device: string, params: OpParams<"session/read">): Promise<Outcome<Handled<OpResult<"session/read">>>> {
  const result: OpResult<"session/read"> =
    params.latest === true ? { session: params.session, turns: await latestReply(deps.reads, params.session) } : await turnsResult(deps.reads, params.session, params.turns ?? READ_TURNS_DEFAULT);
  const last = result.turns.at(-1);
  if (last && deps.db && params.turns === 1 && !params.latest) result.waiting_phase = await waitingPhase(deps.db, params.session, last.id);
  if (params.screen === true) {
    const answer = nodeOutcome(ReadScreenSchema, await deps.nodes.call(device, "session/screen", jsonObject({ session: params.session })));
    if (!answer.ok) return answer;
    result.screen = answer.value;
  }
  return ok({ result });
}

/** An input can join a running turn, or remain queued across several later turns. */
export async function readLetter(db: SqlRunner, session: string, id: string, archived: boolean): Promise<Outcome<Handled<OpResult<"session/read">>>> {
  const match = await letterDelivery(db, session, id);
  const summary = await sessionSummary(db, session);
  let waitState: OpResult<"session/read">["wait_state"];
  if (archived || summary?.archived_at) waitState = "archived";
  else if (summary?.state.presence === "exited") waitState = "exited";
  else if (summary?.state.activity === "waiting" || summary?.pending_interactions) waitState = "waiting";
  if (!match) return ok({ result: { session, turns: [], wait_state: waitState } });
  const { input, turn, epoch } = match;
  const ended = turn && (turn.ended_at !== undefined || ["interrupted", "failed", "completed"].includes(turn.status));
  const delivery = {
    state: input.state,
    ...(input.returned && { returned: true }),
    ...(turn && { turn: ended ? turn.status : "running" }),
    pending_inputs: summary?.pending_inputs ?? 0,
    pending_interactions: summary?.pending_interactions ?? 0,
  };
  const turns = ended ? [{ id: turn.id, user: [], replies: await letterReplies(db, session, epoch, turn.id) }] : [];
  const phase = turn && !ended && waitState === "waiting" ? await waitingPhase(db, session, turn.id, summary) : undefined;
  return ok({ result: { session, delivery, turns, wait_state: waitState, ...(phase && { waiting_phase: phase }) } });
}

/** The requested turns as the command line reads them: what the user wrote, and what the agent answered. */
async function turnsResult(reads: SessionReads, session: string, limit: number): Promise<OpResult<"session/read">> {
  const page = await reads.turns(session, limit);
  if (page === undefined) return { session, turns: [] };
  const texts = textsByTurn(page.items);
  return {
    session,
    turns: page.turns.map((turn) => {
      const own = texts.get(turn.id);
      return { id: turn.id, user: own?.user ?? [], replies: (own?.replies ?? []).map((reply) => reply.text) };
    }),
  };
}

/**
 * The newest turn that has an agent reply, newest last: within it the last `phase: final` message, else the last
 * answer. A running turn without replies is skipped, so the previous turn's reply is read instead.
 */
async function latestReply(reads: SessionReads, session: string): Promise<OpResult<"session/read">["turns"]> {
  let before: number | undefined;
  for (;;) {
    const page = await reads.turns(session, LATEST_SCAN_TURNS, before);
    if (page === undefined) return [];
    const found = pickReply(page.turns, page.items);
    if (found !== undefined) return [found];
    const oldest = page.turns[0];
    if (!page.has_more_before || oldest === undefined) return [];
    before = oldest.pos;
  }
}

interface ReplyText {
  readonly text: string;
  /** ABP's `agent_message.phase`: `commentary` or `final`. */
  readonly phase?: string;
}

/** One turn's texts, in position order. */
type TurnTexts = Map<string, { readonly user: string[]; readonly replies: ReplyText[] }>;

/** The user and agent texts of these items, by turn. The items arrive in position order. */
function textsByTurn(items: readonly Item[]): TurnTexts {
  const texts: TurnTexts = new Map();
  for (const item of items) {
    const body = knownItemBody(item.body);
    if (body?.type !== "user_message" && body?.type !== "agent_message") continue;
    const own = texts.get(item.turn) ?? { user: [], replies: [] };
    if (body.type === "user_message") own.user.push(letterText(body.text, item.ext));
    else own.replies.push({ text: body.text, ...(body.phase === undefined ? {} : { phase: body.phase }) });
    texts.set(item.turn, own);
  }
  return texts;
}

function pickReply(turns: readonly Turn[], items: readonly Item[]): OpResult<"session/read">["turns"][number] | undefined {
  const texts = textsByTurn(items);
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn === undefined) continue;
    const own = texts.get(turn.id);
    if (own === undefined || own.replies.length === 0) continue;
    let chosen = own.replies[own.replies.length - 1];
    for (let j = own.replies.length - 1; j >= 0; j--) {
      const candidate = own.replies[j];
      if (candidate?.phase === "final") {
        chosen = candidate;
        break;
      }
    }
    if (chosen === undefined) continue;
    return { id: turn.id, user: own.user, replies: [chosen.text] };
  }
  return undefined;
}
