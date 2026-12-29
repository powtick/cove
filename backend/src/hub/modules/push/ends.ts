// The regular ends of turns as notifications: which of them are told, and the reply they quote. The rule itself is
// sessions/starter.ts.
import { type EventEnvelope, knownEvent, type Turn } from "@agent-bridge/protocol";

import type { SqlRunner } from "../../../platform/db.js";
import type { Notice } from "../../db/repos/notification-model.js";
import { retire, storedTurns, turnReplies } from "../../db/repos/notifications.js";
import { firstSentence, replyTurn } from "../../sessions/reply.js";
import { starterOf, tellEnd, turnMessages } from "../../sessions/starter.js";
import { inputRequest, notificationIdentity, notificationKey } from "./identity.js";
import { noticeOf } from "./policy.js";

interface Place {
  readonly domain: string;
  readonly session: string;
  readonly epoch: number;
}

/** What a page of events says about turns. */
export class PageTurns {
  /** The turns it updates, as they are at its end. */
  readonly updated = new Map<string, Turn>();
  /** The turns it adds a reply to, by the key of their notification. */
  readonly replied = new Map<string, string>();

  constructor(
    private readonly at: Place,
    events: readonly EventEnvelope[],
  ) {
    for (const env of events) {
      const turn = replyTurn(env);
      if (turn) this.replied.set(notificationKey(at.domain, at.session, "done", turn), turn);
      const event = env.event.type === "turn_updated" ? knownEvent(env.event) : undefined;
      if (event?.type === "turn_updated") this.updated.set(event.turn.id, event.turn);
    }
  }

  /** Turns that were over before their reply came, and were not told for want of it. */
  async answeredLate(tx: SqlRunner, known: ReadonlyMap<string, Notice>): Promise<Notice[]> {
    const open = [...this.replied].filter(([key, turn]) => !known.has(key) && !this.updated.has(turn)).map(([, turn]) => turn);
    const { domain, session, epoch } = this.at;
    const notices: Notice[] = [];
    for (const turn of await storedTurns(tx, session, epoch, open)) {
      const notice = noticeOf(domain, { session, epoch, seq: 0, event: { type: "turn_updated", turn } }, notificationIdentity, inputRequest);
      if (notice?.kind !== "done") continue;
      this.updated.set(turn.id, turn);
      notices.push(notice);
    }
    return notices;
  }

  /** Final transcript entries may arrive after their turn was already announced. */
  async quoteReplies(tx: SqlRunner, latest: Notice[], before: ReadonlyMap<string, Notice>): Promise<void> {
    const fresh = new Set(latest.map((n) => n.key));
    for (const key of this.replied.keys()) {
      const old = before.get(key);
      if (old?.kind === "done" && !old.closed && !fresh.has(key)) latest.push({ ...old });
    }
    const ends = latest.filter((n) => n.kind === "done");
    const replies = await turnReplies(
      tx,
      this.at.session,
      this.at.epoch,
      ends.map((n) => n.request),
    );
    for (const notice of ends) {
      const old = before.get(notice.key);
      notice.preview = firstSentence(replies.get(notice.request));
      if (old?.id === notice.id && old.preview !== notice.preview) notice.revision = old.revision + 1;
    }
  }

  /** Leaves out the ends that are somebody else's to read. One that never will be told is not looked at again. */
  async told(tx: SqlRunner, latest: readonly Notice[], before: ReadonlyMap<string, Notice>, main: boolean): Promise<Notice[]> {
    const { session, epoch } = this.at;
    const ends = latest.filter((n) => n.kind === "done" && !before.has(n.key));
    const messages = await turnMessages(
      tx,
      session,
      epoch,
      ends.map((n) => n.request),
    );
    const silent = new Set<string>();
    const never: string[] = [];
    for (const { key, request, preview } of ends) {
      const turn = this.updated.get(request);
      const starter = turn ? starterOf(turn, messages.get(request) ?? []) : "unknown";
      if (tellEnd(starter, { main, replied: preview !== undefined }).ring) continue;
      silent.add(key);
      if (starter === "task" || (starter === "session" && !main)) never.push(key);
    }
    await retire(tx, session, never);
    return latest.filter((n) => !silent.has(n.key));
  }
}
