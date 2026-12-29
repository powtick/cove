// A hub whose notifications are watched on a desktop stream and on a phone.
import { expect } from "bun:test";
import type { Event, EventEnvelope, Ext, Interaction, JsonValue, KnownEvent, Turn } from "@agent-bridge/protocol";
import type { HubApp } from "../../../src/hub/app.js";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { JobRunner } from "../../../src/hub/jobs/runner.js";
import { pushJobHandlers } from "../../../src/hub/modules/push/jobs.js";
import { relevant } from "../../../src/hub/notices/notice.js";
import { COVE_EXT } from "../../../src/hub/stamp.js";
import type { OpName } from "../../../src/ops/index.js";
import type { ApnsDelivery, ApnsRegistration, ApnsResult } from "../../../src/platform/apns.js";
import { ids, now } from "../../contract/fixtures.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { clientSecret } from "../../contract/hub-fixture.js";
import { type TestDatabase, useDatabaseTemplate } from "../../db/database.js";
import { runTestApp } from "../support/app.js";
import { FakeScheduler } from "../support/fakes.js";

export const session = ids.session;
export const registration = { token: "deadbeef", environment: "sandbox", public_key: "NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ=", key_id: "test" };
export function card(id: string, rev = 1, state = "pending", occurrence = "one"): KnownEvent {
  const interaction: Interaction = {
    id,
    rev,
    state,
    occurrence,
    kind: "question",
    turn: "turn",
    title: "A question",
    prompt: "Choose one",
    options: [],
    questions: [{ id: "q", mode: "single", text: "Choose one", options: [{ id: "y", label: "Yes" }] }],
    answerable: ["client"],
    created_at: now,
    source: { decoder: "fixture", decoder_version: "1", channel: "hook" },
  };
  return rev === 1 ? { type: "interaction_opened", interaction } : { type: "interaction_updated", interaction };
}
export const by = (kind: string) => ({ [COVE_EXT]: { from: { kind } } });
export function turn(id: string, status: string, ext: Ext | null = by("device")): { type: "turn_updated"; turn: Turn } {
  return {
    type: "turn_updated",
    turn: { id, pos: 1, initiator: { kind: "user" }, status, started_at: now, ended_at: now, ...(ext && { ext }), ...(status === "failed" && { error: { name: "failed", message: "Task failed" } }) },
  };
}

/** Call at the top of a test file: the database it copies is gone once that file is done. */
export function usePushHub() {
  const openDatabase = useDatabaseTemplate(hubDatabaseTemplate);
  return async (cleanup: AsyncDisposableStack) => startHub(cleanup.use(await openDatabase()), cleanup);
}

async function startHub({ db }: TestDatabase, cleanup: AsyncDisposableStack) {
  let time = Date.parse(now);
  let next = 0;
  const clock = { now: () => new Date(time) };
  const scheduler = new FakeScheduler(() => time);
  const sent: ApnsDelivery[] = [];
  let answer: (r: ApnsRegistration, d: ApnsDelivery) => Promise<ApnsResult> = async () => ({ invalid: false });
  const errors: string[] = [];
  let worker: JobRunner | undefined;
  const options = {
    clock,
    scheduler,
    newId: () => `push-id-${++next}`,
    wakeJobs: () => worker?.wake(),
    mobilePush: {
      send: (r: ApnsRegistration, d: ApnsDelivery) => {
        sent.push(d);
        return answer(r, d);
      },
    },
  };
  let app = await runTestApp(db, options);
  const makeRunner = (a: HubApp) =>
    new JobRunner({
      db,
      clock,
      scheduler,
      handlers: a.push ? pushJobHandlers(a.push) : {},
      onError: (task) => {
        errors.push(task);
      },
    });
  worker = makeRunner(app);
  const stop = async () => {
    await worker?.stop();
    await app.close();
  };
  cleanup.defer(stop);
  const store = new PostgresAbpStore(db);
  let seq = 0;
  let epoch = 1;
  async function append(event: Event, wake = true) {
    const env: EventEnvelope = { session, seq: ++seq, epoch, event };
    await store.appendEvent(session, env);
    if (wake && relevant(env)) {
      app.pushTimeline.written(session);
      await app.pushTimeline.idle();
      await idle();
    }
  }
  async function idle() {
    await worker?.idle();
  }
  const call = (client: string, op: OpName, params: JsonValue = {}) =>
    app.gateway.calls.call({ kind: "client", client, device: ids.personalDevice }, op, params, { connection: { id: client, isOpen: () => true } });
  async function http(path: string, actor: "owner" | "phone" | "owner_second" = "owner", body?: object) {
    const r = await app.http.handle(
      new Request("https://hub.test" + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${clientSecret(actor)}` }, ...(body && { body: JSON.stringify(body) }) }),
      "local",
    );
    if (r.kind !== "response") throw new Error("expected response");
    return r.response;
  }
  async function stream(actor: "owner" | "owner_second" = "owner") {
    const r = await http("/notify", actor);
    expect(r.status).toBe(200);
    const reader = r.body!.getReader();
    cleanup.defer(() => reader.cancel());
    return async () => {
      const { value } = await reader.read();
      const data = new TextDecoder().decode(value);
      const lines = data.split("\n");
      return { event: lines[0]?.slice(7), data: JSON.parse(lines[1]!.slice(6)) };
    };
  }
  return {
    db,
    errors,
    sent,
    call,
    http,
    stream,
    append,
    register: async () => expect((await call(ids.phoneClient, "push/register", registration)).outcome).toMatchObject({ ok: true }),
    advance: async (ms: number) => {
      time += ms;
      scheduler.runDue();
      await idle();
    },
    setAnswer: (fn: typeof answer) => {
      answer = fn;
    },
    newEpoch: async () => {
      await store.beginEpoch(session, ++epoch, "fixture");
      seq = 0;
    },
    restart: async (enabled = true) => {
      await stop();
      app = await runTestApp(db, enabled ? options : { ...options, modules: [] });
      worker = makeRunner(app);
      worker.wake();
      await idle();
    },
    get app() {
      return app;
    },
  };
}
