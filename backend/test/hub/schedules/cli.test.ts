// `cove task` as the hub answers it: the directory, agent and session the CLI names become the ids a task stores.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { JsonValue } from "@agent-bridge/protocol";

import type { HubApp } from "../../../src/hub/app.js";
import type { Principal } from "../../../src/hub/gateway/policy/index.js";
import { OPS } from "../../../src/ops/index.js";
import { agent, ids, path } from "../../contract/fixtures.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { startTestApp } from "../support/app.js";

let database: TestDatabase;
let app: HubApp;
const here: Principal = { kind: "person", device: ids.personalDevice };
let request = 0;

beforeAll(async () => {
  database = await openSchemaDatabase();
  app = await startTestApp(database.db);
});
afterAll(async () => {
  await app.close();
  await database[Symbol.asyncDispose]();
});

const triggers = [{ kind: "schedule", rule: { kind: "daily", time: "09:00" }, timezone: "UTC" }];

async function call(op: string, params: Record<string, JsonValue>) {
  const { reply, effects } = await app.gateway.callCli(here, op, params, () => true, "test");
  await app.gateway.applyEffects(effects);
  return reply;
}
async function create(action: Record<string, JsonValue>) {
  const reply = await call("task/create", { request_id: `cli-${++request}`, name: "From the shell", triggers, action: { prompt: "Go", attachments: [], config: {}, ...action } });
  return reply.ok ? OPS["task/create"].result.parse(reply.result).task : reply.error.name;
}

test("a directory becomes its checkout, a new worktree its repository", async () => {
  expect(await create({ kind: "create", agent, place: { cwd: path.repo } })).toMatchObject({
    action: { kind: "create", device: ids.personalDevice, agent, workspace: ids.workspace, worktree: ids.mainWorktree, new_worktree: false },
    created_by: { kind: "device", device: ids.personalDevice },
  });
  const fresh = await create({ kind: "create", agent, place: { cwd: path.repo, new_worktree: {} } });
  expect(fresh).toMatchObject({ action: { workspace: ids.workspace, new_worktree: true } });
  expect(fresh).not.toHaveProperty("action.worktree");
});

test("a command keeps its form, an unknown session is refused", async () => {
  expect(await create({ kind: "create", agent: "shell", form: "terminal", place: { cwd: path.home } })).toMatchObject({ action: { agent: "shell", form: "terminal", workspace: ids.plainWorkspace } });
  expect(await create({ kind: "send", session: ids.missing })).toBe("not_found");
  expect(await create({ kind: "send", session: ids.archivedSession })).toMatchObject({ action: { kind: "send", session: ids.archivedSession } });
  expect(await create({ kind: "send", session: ids.session })).toMatchObject({ action: { kind: "send", session: ids.session } });
});

test("an edit resolves the same way and needs the current version", async () => {
  const task = await create({ kind: "send", session: ids.session });
  if (typeof task !== "object" || task === null || !("version" in task)) throw new Error(String(task));
  const changes = { action: { kind: "create", agent, place: { cwd: path.repo }, prompt: "Again", attachments: [], config: {} } };
  expect(await call("task/update", { task: task.id, version: 1, changes })).toMatchObject({ ok: true, result: { task: { version: 2, action: { worktree: ids.mainWorktree, prompt: "Again" } } } });
  expect(await call("task/update", { task: task.id, version: 1, changes: { name: "Late" } })).toMatchObject({ ok: false, error: { name: "conflict" } });
});
