// Closing the sessions a topic lets go of (docs/architecture/topics.md): the main one another took over from, or all of
// them when the topic is dissolved. One background job each, so a hub that stops in between goes on where it was and
// a device out of reach is asked again once it may be back.
import type { Clock } from "../../shared/clock.js";
import { TOPIC_CLOSE_RETRY_MS } from "../../shared/constants.js";
import type { JobRow } from "../db/repos/jobs.js";
import { sessionFacts } from "../db/repos/sessions.js";
import type { Effects } from "../handlers/context.js";
import { jsonObject } from "../handlers/context.js";
import type { JobOutcome } from "../jobs/runner.js";
import { archiveOrphanClose } from "../sessions/archive.js";
import type { SessionDeps } from "../sessions/deps.js";
import { activeTransfers, backfillHomes } from "./home.js";

export interface TopicCloser {
  readonly sessions: SessionDeps;
  readonly clock: Clock;
  readonly applyEffects: (effects: Effects | undefined) => Promise<void>;
}

export function topicJobHandlers({ sessions, clock, applyEffects }: TopicCloser) {
  return {
    topic_home: async (job: JobRow): Promise<JobOutcome> => {
      const topic = String(job.params.topic);
      const session = await sessionFacts(sessions.db, job.dedupe_key);
      if (!session || session.replaced_by) return { kind: "done" };
      if (activeTransfers(sessions).has(topic)) return { kind: "again", at: new Date(clock.now().getTime() + TOPIC_CLOSE_RETRY_MS) };
      const ids = await backfillHomes(sessions, session.device, topic);
      if (ids.length) await applyEffects({ topics: ids, homeNames: ids });
      return { kind: "done" };
    },
    topic_close: async (job: JobRow): Promise<JobOutcome> => {
      const session = typeof job.params.session === "string" ? job.params.session : job.dedupe_key;
      const now = await sessionFacts(sessions.db, session);
      if (now === undefined || now.archived) return { kind: "done" };
      const answer = await sessions.abp.call("session/close", jsonObject({ session, mode: "terminate", idempotency_key: `${job.id}/close` }));
      if (answer.kind === "error") {
        // Its process is gone already: only the row is left to close.
        const orphan = await archiveOrphanClose(sessions, session, answer.name);
        await applyEffects(orphan?.effects);
        if (orphan) return { kind: "done" };
      }
      return answer.kind === "ok" ? { kind: "done" } : { kind: "again", at: new Date(clock.now().getTime() + TOPIC_CLOSE_RETRY_MS) };
    },
  };
}
