import { afterEach, expect, spyOn, test } from "bun:test";
import { FirstInputSchema } from "@agent-bridge/protocol";
import { listEntries } from "../../../src/hub/db/repos/inbox.js";
import { eventPage } from "../../../src/hub/db/repos/plugin-events.js";
import { claimRequest, getRequest, markDispatched, orphanUnfinished, settleRequest } from "../../../src/hub/db/repos/requests.js";
import { paramsHash } from "../../../src/hub/gateway/requests.js";
import { Deliveries } from "../../../src/hub/modules/plugins/deliver.js";
import { ok, refuse } from "../../../src/hub/outcome.js";
import { OPS, opMethod } from "../../../src/ops/index.js";
import { REQUEST_KEEP_MS } from "../../../src/shared/constants.js";
import { ids, standard } from "../../contract/fixtures.js";
import { seedHub } from "../../contract/hub-fixture.js";
import { contractPlugins } from "../../contract/hub-plugins.js";
import { runTestApp } from "../support/app.js";
import { closeFixture, event, fixture } from "./service-fixture.js";

afterEach(closeFixture);

const who = { kind: "client" as const, client: ids.ownerClient, device: ids.personalDevice };
const scope = "c:" + who.client;
const launch = { agent: "codex", device: "d", place: { workspace: "local" } };

async function thread() {
  const f = await fixture();
  await seedHub(f.db, standard);
  await f.db.query("delete from inbox_entries");
  const plugin = await f.installed();
  await f.service.events.configure(plugin, { type: event.type, enabled: true }, (await f.row()).version);
  const item = await f.service.keep(plugin, { ...event, key: "thread" }, false);
  if (!item?.entry || !item.version) throw new Error("Missing event");
  const request = { events: [item.id], entry: item.entry, version: item.version, request_id: "delivery", text: "Handle" };
  const options = { newId: f.newId, plugins: contractPlugins(f.root), clock: f.clock };
  return { ...f, plugin, request, app: () => runTestApp(f.db, options), list: () => listEntries(f.db, undefined, 5) };
}

test("the gateway joins an in-flight request, checks its fingerprint and replays the same reply even after restart", async () => {
  const f = await thread();
  const p = { ...f.request, target: { kind: "session", session: ids.session } };
  const app = await f.app();
  const call = async () => (await app.gateway.calls.call(who, "plugin/deliver", p)).outcome;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const prompt = spyOn(app.gateway, "callCli").mockImplementation(async () => {
    entered.resolve();
    await release.promise;
    return { reply: { ok: true, result: {} } };
  });
  const reply = call();
  try {
    await Promise.race([
      entered.promise,
      reply.then((v) => {
        throw new Error(JSON.stringify(v));
      }),
    ]);
    const second = call();
    expect((await app.gateway.calls.call(who, "plugin/deliver", { ...p, text: "different" })).outcome).toEqual(refuse("idempotency_mismatch"));
    release.resolve();
    const first = await reply;
    expect(first).toMatchObject({ ok: true, value: { session: ids.session } });
    expect(await second).toEqual(first);
    expect(await call()).toEqual(first);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(await f.list()).toEqual([]);
  } finally {
    release.resolve();
    prompt.mockRestore();
    await app.close();
  }
  // Stop after the receipt and Inbox commit but before the outer request records its result.
  await f.db.query("update requests set state='pending',result=null where scope=$1 and request_id=$2", [scope, p.request_id]);
  const again = await f.app();
  try {
    expect((await getRequest(f.db, scope, p.request_id))?.state).toBe("unknown");
    expect((await again.gateway.calls.call(who, "plugin/deliver", p)).outcome).toEqual(await reply);
    expect((await getRequest(f.db, scope, p.request_id))?.state).toBe("done");
  } finally {
    await again.close();
  }
});

for (const kind of ["new_session", "new_topic"] as const) {
  test(`${kind} uses one child request and recovers its launch after the hub stops`, async () => {
    const f = await thread();
    const p = { ...f.request, target: { kind, ...launch } };
    const service = new Deliveries(f);
    let starts = 0;
    let input = "";
    const first = service.deliver(scope, p, async (method, params) => {
      if (method !== "topic/start" && method !== "session/create") throw new Error("wrong launch");
      starts++;
      input = FirstInputSchema.parse(params.first_input).input_id;
      expect(params.request_id).toEqual(input);
      const now = f.clock.now();
      await claimRequest(f.db, { scope, request_id: input, op: opMethod(method), params_hash: paramsHash(params), expires_at: now }, now);
      await markDispatched(f.db, scope, input, ids.linuxDevice, now);
      return refuse("result_unknown");
    });
    const replay = service.deliver(scope, p, async () => {
      throw new Error("duplicate request");
    });
    expect(await first).toMatchObject({ ok: false, error: "result_unknown" });
    expect(await replay).toEqual(await first);
    await orphanUnfinished(f.db, f.clock.now());
    const again = new Deliveries(f);
    const unexpected = async () => {
      throw new Error("duplicate launch");
    };
    expect(await again.deliver(scope, p, unexpected)).toMatchObject({ ok: false, error: "result_unknown" });
    expect(await f.list()).toHaveLength(1);
    // The node reconciles the create after reconnecting.
    await settleRequest(f.db, scope, input, { ok: true, result: { session: { id: "created" } } }, f.clock.now());
    const answer = ok({ session: "created", input_id: input });
    expect(await again.deliver(scope, p, unexpected)).toEqual(answer);
    expect(await f.list()).toHaveLength(0);
    expect(await new Deliveries(f).deliver(scope, p, unexpected)).toEqual(answer);
    expect(await again.deliver(scope, { ...p, text: "other" }, unexpected)).toEqual(refuse("idempotency_mismatch"));
    expect(starts).toBe(1);
  });
}

test("a recorded input settles a lost prompt without a second write or retargeting a changed topic", async () => {
  const f = await thread();
  await f.db.query("update session_topics set main_session=$1 where id=$2", [ids.session, ids.topic]);
  const p = { ...f.request, target: { kind: "topic" as const, topic: ids.topic } };
  let input = "";
  const lost = await new Deliveries(f).deliver(scope, p, async (method, params) => {
    expect(method).toBe("session/prompt");
    input = String(params.input_id);
    return refuse("result_unknown");
  });
  expect(lost.ok).toBe(false);
  await f.db.query("update session_topics set main_session=$1 where id=$2", [ids.secondSession, ids.topic]);
  await f.db.query("insert into abp_events(session,epoch,seq,envelope) values($1,1,900,$2)", [ids.session, JSON.stringify({ event: { type: "input_updated", input: { id: input } } })]);
  const found = await new Deliveries(f).deliver(scope, p, async () => {
    throw new Error("duplicate prompt");
  });
  expect(found).toEqual(ok({ session: ids.session, input_id: input }));
  expect(await f.list()).toEqual([]);
});

test("a stop before dispatch preserves the body and id, a definitive failure frees a fresh request", async () => {
  const f = await thread();
  const p = { ...f.request, target: { kind: "new_topic" as const, ...launch } };
  let original: unknown;
  const interrupted = await new Deliveries(f)
    .deliver(scope, p, async (method, params) => {
      original = { method, params };
      const now = f.clock.now();
      await claimRequest(f.db, { scope, request_id: String(params.request_id), op: opMethod(method), params_hash: paramsHash(params), expires_at: now }, now);
      throw new Error("hub stopped");
    })
    .catch((err: unknown) => err);
  expect(interrupted).toEqual(new Error("hub stopped"));
  const again = new Deliveries(f);
  await orphanUnfinished(f.db, f.clock.now());
  const failure = await again.deliver(scope, p, async (method, params) => {
    expect(await getRequest(f.db, scope, String(params.request_id))).toBeUndefined();
    expect(original).toEqual({ method, params });
    return refuse("launch_failed");
  });
  expect(failure).toEqual(refuse("launch_failed"));
  expect(await f.list()).toHaveLength(1);
  expect(await again.deliver(scope, { ...p, request_id: "retry" }, async () => ok("created"))).toMatchObject({ ok: true, value: { session: "created" } });
  expect(await f.list()).toHaveLength(0);
});

test("a retry after losing a prompt reply keeps the input id, the original topic lead and the envelope", async () => {
  const f = await thread();
  await f.db.query("update session_topics set main_session=$1 where id=$2", [ids.session, ids.topic]);
  const params = { ...f.request, target: { kind: "topic", topic: ids.topic } };
  const app = await f.app();
  const call = async () => (await app.gateway.calls.call(who, "plugin/deliver", params)).outcome;
  const prompt = spyOn(app.gateway, "callCli")
    .mockResolvedValueOnce({ reply: { ok: false, error: { name: "result_unknown" } } })
    .mockResolvedValue({ reply: { ok: true, result: {} } });
  try {
    expect(await call()).toEqual(refuse("result_unknown", { request_id: params.request_id }));
    expect((await getRequest(f.db, scope, params.request_id))?.state).toBe("unknown");
    await f.db.query("update session_topics set main_session=$1 where id=$2", [ids.secondSession, ids.topic]);
    const result = await call();
    expect(result).toMatchObject({ ok: true, value: { session: ids.session } });
    expect(prompt.mock.calls[0]?.[2]).toEqual(prompt.mock.calls[1]?.[2]);
    expect(prompt.mock.calls[0]?.[4]).toBe(prompt.mock.calls[1]?.[4]);
    expect(await call()).toEqual(result);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(await f.list()).toHaveLength(0);
  } finally {
    prompt.mockRestore();
    await app.close();
  }
});

test("a launch committed before restart is recoverable after the request cache expires", async () => {
  const f = await thread();
  const p = { ...f.request, target: { kind: "new_session" as const, ...launch } };
  let input = "";
  const lost = await new Deliveries(f).deliver(scope, p, async (_, params) => {
    input = String(params.request_id);
    await f.db.query("update sessions set request_id=$1,created_by=$2::text::jsonb where id=$3", [input, JSON.stringify({ kind: "device", client: who.client, device: who.device }), ids.session]);
    return refuse("result_unknown");
  });
  expect(lost.ok).toBe(false);
  f.advance(REQUEST_KEEP_MS + 1);
  expect(
    await new Deliveries(f).deliver(scope, p, async () => {
      throw new Error("duplicate session");
    }),
  ).toEqual(ok({ session: ids.session, input_id: input }));
  expect(await f.list()).toEqual([]);
});

test("through sends every unseen page in the open snapshot and leaves the original row for later arrivals", async () => {
  const f = await thread();
  const emit = (id: string) => f.service.keep(f.plugin, { ...event, id, key: "thread", title: id }, false);
  await Promise.all(Array.from({ length: 11 }, (_, i) => emit("earlier-" + i)));
  const last = await emit("card");
  if (!last) throw new Error("missing boundary");
  const card = await eventPage(f.db, f.plugin, { event: last.id, limit: 1 });
  expect(card.items).toHaveLength(1);
  expect(card.entry_count).toBe(13);
  expect(card.destinations?.has_sessions).toBe(true);
  const tail = await emit("after-open");
  const p = { entry: f.request.entry, through: last.id, target: { kind: "session", session: ids.session }, request_id: "snapshot" };
  const app = await f.app();
  const call = async () => (await app.gateway.calls.call(who, "plugin/deliver", p)).outcome;
  const prompt = spyOn(app.gateway, "callCli").mockResolvedValue({ reply: { ok: true, result: {} } });
  try {
    const first = await call();
    expect(first.ok).toBe(true);
    const message = JSON.stringify(prompt.mock.calls[0]?.[2]);
    expect(message).toContain("earlier-0");
    expect(message).toContain("earlier-10");
    expect(message).not.toContain("after-open");
    expect(await f.list()).toMatchObject([{ id: p.entry, request: tail?.id, event: { count: 1 } }]);
    expect(await call()).toEqual(first);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect((await app.gateway.calls.call(who, "plugin/deliver", { ...p, request_id: "other" })).outcome).toMatchObject({ error: "conflict", data: first.ok ? first.value : {} });
    expect((await f.db.query("select event_id from plugin_event_links where manual")).rows).toHaveLength(13);
  } finally {
    prompt.mockRestore();
    await app.close();
  }
});

test("only one explicit successor can claim an observed receipt across devices and retries", async () => {
  const f = await thread();
  const second = await f.service.keep(f.plugin, { ...event, id: "later", key: "thread" }, false);
  if (!second) throw new Error("missing event");
  const target = { kind: "new_session" as const, ...launch };
  const service = new Deliveries(f);
  const first = await service.deliver(scope, { entry: f.request.entry, through: second.id, request_id: "first", target }, async () => ok("first"));
  if (!first.ok) throw new Error(first.error);
  const read = async () => eventPage(f.db, f.plugin, { event: second.id, limit: 1 });
  expect((await read()).delivery_id).toBe(first.value.input_id);
  const repeat = { target, request_id: "again", again: first.value.input_id };
  let dispatches = 0;
  const send = async () => {
    dispatches++;
    return ok("second");
  };
  const results = await Promise.all([service.deliver(scope, repeat, send), service.deliver("c:other", { ...repeat, request_id: "racing" }, send)]);
  const winner = results.find((r) => r.ok);
  if (!winner?.ok) throw new Error(JSON.stringify(results));
  expect(dispatches).toBe(1);
  expect(results).toContainEqual(refuse("conflict", winner.value));
  expect(winner.value.input_id).not.toBe(first.value.input_id);
  const card = await read();
  expect(card.items[0]?.session).toBe("second");
  expect(card.delivery_id).toBe(winner.value.input_id);
  expect((await f.db.query("select event_id from plugin_event_links where input_id=$1", [winner.value.input_id])).rows).toHaveLength(2);
  const again = new Deliveries(f);
  const retry = results[0]?.ok ? await again.deliver(scope, repeat, send) : await again.deliver("c:other", { ...repeat, request_id: "racing" }, send);
  expect(retry).toEqual(winner);
  expect(await again.deliver(scope, { ...repeat, request_id: "stale" }, send)).toEqual(refuse("conflict", winner.value));
  expect(await again.deliver(scope, { target, events: [second.id], request_id: "unmarked" }, send)).toEqual(refuse("conflict", winner.value));
  expect(dispatches).toBe(1);
  const one = { ...repeat, again: winner.value.input_id, events: [second.id] };
  expect(await again.deliver(scope, { ...one, request_id: "failed" }, async () => refuse("launch_failed"))).toEqual(refuse("launch_failed"));
  expect((await read()).delivery_id).toBe(one.again);
  const third = await again.deliver(scope, { ...one, request_id: "third" }, async () => ok("third"));
  expect(third).toMatchObject({ ok: true, value: { session: "third" } });
  expect((await eventPage(f.db, f.plugin, { event: f.request.events[0], limit: 1 })).delivery_id).toBe(winner.value.input_id);
});

test("a scope must be a complete list, an entry boundary or an observed manual receipt", async () => {
  const schema = OPS["plugin/deliver"].params;
  const args = { request_id: "id", target: { kind: "session", session: ids.session } };
  for (const invalid of [
    {},
    { entry: "row" },
    { through: "a" },
    { entry: "row", through: "a", version: 1 },
    { entry: "row", through: "a", events: ["a"] },
    { again: true },
    { again: "prior", entry: "row", through: "a" },
  ]) {
    expect(schema.safeParse({ ...args, ...invalid }).success).toBe(false);
  }
  const f = await thread();
  const service = new Deliveries(f);
  const p = { ...f.request, target: { kind: "new_session" as const, ...launch } };
  const wrong = await f.service.keep(f.plugin, { ...event, id: "unrelated", key: "unrelated" }, false);
  if (!wrong) throw new Error("no second entry");
  const send = async () => {
    throw new Error("unrelated delivery");
  };
  expect(await service.deliver(scope, { target: p.target, entry: p.entry, through: wrong.id, request_id: "wrong" }, send)).toEqual(refuse("conflict"));
  expect(await service.deliver(scope, { target: p.target, events: p.events, again: "unrelated", request_id: "false" }, send)).toEqual(refuse("conflict"));
  expect(await f.list()).toHaveLength(2);
});

test("a new topic can start in its home, including the selected projects", async () => {
  const f = await thread();
  const repos = [{ device: ids.personalDevice, workspace: ids.workspace }];
  const p = OPS["plugin/deliver"].params.parse({ ...f.request, target: { kind: "new_topic", device: ids.personalDevice, agent: "codex", repos } });
  expect(
    await new Deliveries(f).deliver(scope, p, async (method, params) => {
      expect(method).toBe("topic/start");
      expect(params.place).toBeUndefined();
      expect(OPS["topic/start"].params.parse(params).repos).toEqual(repos);
      return ok(ids.session);
    }),
  ).toMatchObject({ ok: true });
});

test("agent forwards follow a changed lead, preserving the report flags and returning the effective setting", async () => {
  const f = await thread();
  const app = await f.app();
  const principal = { kind: "agent" as const, device: ids.personalDevice, session: ids.session };
  const prompt = spyOn(app.gateway, "callCli").mockResolvedValue({ reply: { ok: true, result: { report: true } } });
  try {
    for (const session of [ids.session, ids.secondSession]) {
      await f.db.query("update session_topics set main_session=$1 where id=$2", [session, ids.topic]);
      const p = { request_id: "fwd-" + session, events: f.request.events.map((id) => ({ id, plugin: f.plugin })), target: { kind: "topic", topic: ids.topic }, report: true, report_wait: true };
      const reply = await app.gateway.calls.call(principal, "plugin/forward", p);
      expect(reply.outcome).toMatchObject({ ok: true, value: { session, report: true } });
      expect(prompt.mock.calls.at(-1)?.[2]).toMatchObject({ session, report: true, report_wait: true });
    }
  } finally {
    prompt.mockRestore();
    await app.close();
  }
});
