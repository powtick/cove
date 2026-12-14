// A CLI invocation uses one-shot calls on cli.sock. Replay the committed ABP events and App list changes
// between polls, with a boot-scoped cursor. Raw terminal bytes and uncommitted events never enter the stream.
import type { EventEnvelope, JsonObject } from "@agent-bridge/protocol";
import { type OpParams, SESSION_EVENT_TYPES } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { jsonObject } from "../handlers/context.js";
import { ChangeLog } from "./log.js";

export class PeerEvents {
  readonly #log: ChangeLog;
  constructor(epoch: number) {
    this.#log = new ChangeLog({ epoch });
  }

  timeline(session: string, events: readonly EventEnvelope[]): void {
    for (const envelope of events) this.#log.record({ topic: "sessions", value: { session, type: SESSION_EVENT_TYPES.timeline, envelope: jsonObject(envelope) } });
  }

  summary(session: string, view?: JsonObject): void {
    this.#log.record({ topic: "sessions", value: view ? { type: SESSION_EVENT_TYPES.changed, session, view } : { type: SESSION_EVENT_TYPES.removed, session } });
  }

  async page(db: SqlRunner, params: OpParams<"session/events">) {
    const replay = this.#log.resume("sessions", undefined, params.cursor);
    const chunk = replay.changes.slice(0, params.limit ?? PAGE_DEFAULT_LIMIT);
    const targets = params.sessions && new Set(params.sessions);
    const selected = chunk.flatMap((change) => {
      const entry = change.value;
      return entry && typeof entry.session === "string" && typeof entry.type === "string" && (!targets || targets.has(entry.session))
        ? [{ ...entry, type: entry.type, session: entry.session, cursor: { ...change.cursor } }]
        : [];
    });
    // Setup terminals also have ABP events. Only sessions visible in the domain list may expose their timeline.
    const ids = [...new Set(selected.filter((e) => e.type === SESSION_EVENT_TYPES.timeline).map((e) => e.session))];
    const visible = new Set(ids.length ? (await db.query<{ id: string }>("select id from sessions where purpose is null and id=any($1)", [ids])).rows.map((r) => r.id) : []);
    return {
      items: selected.filter((e) => e.type !== SESSION_EVENT_TYPES.timeline || visible.has(e.session)),
      cursor: chunk.at(-1)?.cursor ?? replay.cursor,
      reset: replay.reset,
      more: chunk.length < replay.changes.length,
    };
  }
}
