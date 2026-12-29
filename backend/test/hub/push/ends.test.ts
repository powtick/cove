// Which regular ends are told (docs/architecture/push.md).
import { expect, test } from "bun:test";
import type { Ext, Item, Turn } from "@agent-bridge/protocol";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { ids, now } from "../../contract/fixtures.js";
import { by, session, turn, usePushHub } from "./push-hub.js";

const fixture = usePushHub();

const source = { decoder: "fixture", decoder_version: "1", channel: "transcript" };
const message = (id: string, turn: string, body: Item["body"], ext?: Ext): Item => ({
  ...{ id, turn, pos: 1, rev: 1, created_at: now, final: true, fallback: "", source, body, ...(ext && { ext }) },
  actor: { kind: body.type === "user_message" ? "user" : "agent" },
});
const typed = (id: string, turn: string) => message(id, turn, { type: "user_message", text: "Go on", origin: "terminal" });
const reply = (id: string, turn: string, text = "All done.") => message(id, turn, { type: "agent_message", text });

test("a regular end is told to whoever asked for the work; a topic's main session reports for all it sent out", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const store = new PostgresAbpStore(f.db);
  const told = () => f.sent.filter((d) => d.message.kind === "done").map((d) => d.message.request);
  const end = async (id: string, ext: Ext | null, items: Item[] = [], extra: object = {}) => {
    for (const item of items) await store.putItem(session, 1, item);
    const ended = turn(id, "completed", ext);
    const whole: Turn = Object.assign({}, ended.turn, extra);
    await store.putTurn(session, 1, whole);
    await f.append({ type: "turn_updated", turn: whole });
  };
  const wake = { initiator: { kind: "system" }, wake: { kind: "shell", task: "build" } };

  await end("app", by("device"));
  await end("terminal", null, [typed("typed", "terminal")]);
  await end("sent", by("agent"), [reply("sent-reply", "sent")]);
  await end("steered", by("agent"), [message("opening", "steered", { type: "user_message", text: "Do it", origin: "terminal" }), typed("joined", "steered")]);
  await end("task", by("task"), [reply("task-reply", "task")]);
  await end("woken", null, [reply("woken-reply", "woken")], wake);
  await end("unsaid", null, [reply("unsaid-reply", "unsaid")]);
  expect(told()).toEqual(["app", "terminal", "steered"]);

  await f.db.query("insert into session_topics (id, name, main_session, created_at, updated_at) values ('topic', 'Payments', $1, $2, $2)", [session, now]);
  await end("main-silent", by("agent"));
  await end("main-woken", null, [reply("main-woken-reply", "main-woken")], wake);
  await end("main-task", by("task"), [reply("main-task-reply", "main-task")]);
  expect(told()).toHaveLength(3);
  await end("main", by("agent"), [reply("main-reply", "main")]);
  expect(told().slice(3)).toEqual(["main"]);
  // Its answer can come after the turn is over.
  const late = reply("late-reply", "main-silent", "Everything is in. More follows.");
  await store.putItem(session, 1, late);
  await f.append({ type: "item_added", item: late });
  expect(told().slice(4)).toEqual(["main-silent"]);
  expect(f.sent.at(-1)?.body).toMatchObject({ preview: "Everything is in." });

  // What was another session's to read stays so, also when it is read again after it became a main session.
  await f.newEpoch();
  for (const id of ["sent", "task"]) await end(id, by("agent"), [message(`${id}-again`, id, { type: "agent_message", text: "Done." })]);
  expect(told()).toHaveLength(5);
  expect(f.errors).toEqual([]);
});

test("a run whose answer comes late updates its notification without ringing again", async () => {
  await using cleanup = new AsyncDisposableStack();
  const f = await fixture(cleanup);
  await f.register();
  const run = { task: ids.task, run: "run", session, ok: true, at: now };
  await f.app.push?.taskRun(run);
  await f.app.push?.taskRun({ ...run, preview: "The build is green." });
  await f.app.push?.taskRun({ ...run, preview: "The build is green." });
  await f.advance(0);
  const items = (await (await f.stream())()).data.items;
  expect(items).toMatchObject([{ kind: "done", request: "run", task: { id: ids.task }, preview: "The build is green." }]);
  expect(f.sent.filter((d) => d.message.action === "posted").length).toBeLessThanOrEqual(1);
  expect(f.sent.at(-1)?.body.preview).toBe("The build is green.");
});
