import { expect, test } from "bun:test";
import echo from "@agent-bridge/adapter-echo";
import { isJsonObject, SessionResultSchema } from "@agent-bridge/protocol";

import { echoScript, World } from "../src/index.js";

test.each(["auto", "user"])("an initial %s title survives the first prompt and a decoder upgrade", async (source) => {
  const world = new World({ adapters: [echo], config: { lifecycle: { agents: [{ id: echo.id, version: "1.0.0" }] } } });
  const client = await world.connect("desk");
  const initial = { title: "Initial name", title_source: source };
  const { session } = SessionResultSchema.parse(
    await client.call("session/create", {
      agent: echo.id,
      idempotency_key: "create",
      title: initial.title,
      ...(source === "user" && { title_source: source }),
      first_input: { input_id: "first", parts: [{ type: "text", text: "First prompt" }] },
    }),
  );
  expect(session).toMatchObject(initial);
  expect(await world.store.readEvents(session.id, 1, { to: 1 })).toMatchObject([{ event: { type: "session_updated", patch: { ...initial, state: { presence: "starting" } } } }]);
  await echoScript.ready!(world, session.id);
  await echoScript.deliver!(world, session.id, "First prompt");
  if (source === "user") await echoScript.title!(world, session.id, "From the agent");
  expect(await client.call("sessions/list", {})).toMatchObject({ sessions: [initial] });

  const next = world.restart();
  const head = next.store.head.bind(next.store);
  next.store.head = async (id) => ({ ...(await head(id)), decoder: "echo/terminal@0" });
  await next.open({ id: session.id, agent: echo.id, agent_version: "1.0.0" });
  const reader = await next.connect("reader");
  const snapshot = await reader.subscribe(session.id);
  expect(snapshot.cursor.epoch).toBe(2);
  expect(snapshot.session).toMatchObject(initial);
});

test("an unknown creation source counts as automatic and a source alone does not reserve a title", async () => {
  const world = new World({ adapters: [echo], config: { lifecycle: { agents: [{ id: echo.id, version: "1.0.0" }] } } });
  const client = await world.connect("desk");
  const named = await client.call("session/create", { agent: echo.id, idempotency_key: "named", title: "Initial", title_source: "_future" });
  expect(named).toMatchObject({ session: { title: "Initial", title_source: "auto" } });
  const { session } = SessionResultSchema.parse(await client.call("session/create", { agent: echo.id, idempotency_key: "unnamed", title_source: "user" }));
  expect(session.title_source).toBeUndefined();
  await echoScript.ready!(world, session.id);
  await echoScript.title!(world, session.id, "From the agent");
  expect((await client.subscribe(session.id)).session).toMatchObject({ title: "From the agent", title_source: "agent" });
});

test("the first user line stays in the session and its summary until the agent or the user names it", async () => {
  const world = new World({ adapters: [echo] });
  const session = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(session);
  const check = async (title: string, title_source: string) => {
    expect(phone.snapshot(session).session).toMatchObject({ title, title_source });
    expect(await phone.call("sessions/list", {})).toMatchObject({ sessions: [{ id: session, title, title_source }] });
  };

  await echoScript.deliver!(world, session, "  First question \nMore details");
  await check("First question", "auto");
  await echoScript.endTurn!(world, session);
  await echoScript.deliver!(world, session, "Another question");
  await check("First question", "auto");
  await echoScript.title!(world, session, "First name");
  await check("First name", "agent");
  await echoScript.title!(world, session, "Updated name");
  await check("Updated name", "agent");
  await phone.call("session/set_meta", { session, title: "My name" });
  await echoScript.title!(world, session, "Too late");
  await check("My name", "user");
});

test("clearing a user title leaves it empty across a restart", async () => {
  const world = new World({ adapters: [echo] });
  const session = await echoScript.start(world);
  const client = await world.connect("desk");
  await echoScript.deliver!(world, session, "Original");
  await client.call("session/set_meta", { session, title: "Mine" });
  await client.call("session/set_meta", { session, title: null });
  const next = world.restart();
  await next.open(world.specs.get(session)!);
  const reader = await next.connect("reader");
  expect((await reader.subscribe(session)).session.title).toBeUndefined();
});

test("loading an untitled history recovers its first prompt across pages", async () => {
  const world = new World({ adapters: [echo] });
  const session = await echoScript.start(world);
  const line = `${"a".repeat(79)}🐚`;
  await echoScript.deliver!(world, session, `${line} rest`);
  await echoScript.endTurn!(world, session);
  await echoScript.deliver!(world, session, "Last question");

  // A history written without automatic titles. Preserve the event numbers.
  const read = world.store.readEvents.bind(world.store);
  world.store.readEvents = async (...args) => {
    const page = await read(...args);
    for (const { event } of page) {
      if (event.type === "session_updated" && isJsonObject(event.patch) && event.patch.title_source === "auto") {
        delete event.patch.title;
        delete event.patch.title_source;
      }
    }
    return page;
  };
  const next = world.restart({ config: { history_page: 1 } });
  await next.open(world.specs.get(session)!);
  const reader = await next.connect("reader");
  expect((await reader.subscribe(session)).session).toMatchObject({ title: line, title_source: "auto" });
});
