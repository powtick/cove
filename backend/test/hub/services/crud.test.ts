// Real gateway, Postgres and AES-GCM. The keys are synthetic and no process or network uses them.
import { expect, test } from "bun:test";

import { replaceAgents } from "../../../src/hub/db/repos/agents.js";
import { jsonObject } from "../../../src/hub/handlers/context.js";
import { type MenuModel, OPS, opMethod } from "../../../src/ops/index.js";
import { SecretBox } from "../../../src/platform/crypto.js";
import { expectError, readResult } from "../../contract/case.js";
import { ids, modelAgent, modelFields, now } from "../../contract/fixtures.js";
import { hello, initialize } from "../../contract/gateway.js";
import { clientPeer } from "../../contract/hub-peers.js";
import { changes, subscriber, unwatch, watch } from "../../contract/topics.js";
import { openSchemaDatabase } from "../../db/database.js";
import { startTestApp } from "../support/app.js";
import { fixtureRandom, testMasterKey } from "../support/fakes.js";

const firstKey = "synthetic-crud-key-1111";
const secondKey = "synthetic-rotated-key-2222";

const config = (key: string) => "ANTHROPIC_BASE_URL=https://example.invalid/anthropic\nANTHROPIC_AUTH_TOKEN=" + key;

async function providerFixture(cleanup: AsyncDisposableStack) {
  const { db } = cleanup.use(await openSchemaDatabase({ localOnly: true }));
  const app = await startTestApp(db);
  cleanup.defer(() => app.close());
  async function connect() {
    const principal = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;
    const client = subscriber(await clientPeer(app, principal, "desktop"));
    cleanup.defer(() => client.peer.close());
    expect((await client.call("initialize", initialize)).error).toBeUndefined();
    expect((await client.call("_cove/hello", hello)).error).toBeUndefined();
    return client;
  }
  return { db, connect };
}

test("provider CRUD only returns public views, replays them, and rotates authenticated ciphertext", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { db, connect } = await providerFixture(cleanup);
  const { call } = await connect();
  const observer = await connect();
  const empty = readResult(await call(opMethod("provider/list"), {}), OPS["provider/list"].result);
  expect(empty.items).toEqual([]);
  await watch(observer, "services", empty.cursor);

  const params = { request_id: ids.request, name: "Example", agent: "claude-code", config_text: config(firstKey) };
  const added = await call(opMethod("provider/create"), params);
  const { provider } = readResult(added, OPS["provider/create"].result);
  expect(added.result).toEqual(jsonObject({ provider }));
  expect(provider).toMatchObject({ key_last4: "1111", version: 1, agent: "claude-code" });
  expect(JSON.stringify(added)).not.toContain(firstKey);
  const [initial] = changes(observer.peer, "services");
  expect(initial?.raw.upserts).toEqual([jsonObject(provider)]);

  expect((await call(opMethod("provider/create"), params)).result).toEqual(added.result);
  expectError(await call(opMethod("provider/create"), { ...params, config_text: config(secondKey) }), "idempotency_mismatch");
  expectError(await call(opMethod("provider/create"), { ...params, request_id: ids.secondRequest }), "name_taken");
  expectError(await call(opMethod("provider/create"), { ...params, request_id: "bad-name", name: "invalid\0name" }), "invalid_params");
  expectError(await call(opMethod("provider/update"), { provider: provider.id, version: 1, name: "invalid\0name" }), "invalid_params");
  expectError(await call(opMethod("provider/update"), { provider: provider.id, version: 1, name: firstKey }), "invalid_secret", { field: "api_key" });
  const first = await readSealed();
  expect(new TextDecoder().decode(first.ciphertext)).not.toContain(firstKey);
  const box = new SecretBox(testMasterKey, fixtureRandom());
  expect(box.open(provider.id, first)).toBe(JSON.stringify({ ANTHROPIC_AUTH_TOKEN: firstKey }));
  expect(box.open(ids.missing, first)).toBeUndefined();

  await unwatch(observer, "services");
  const updated = readResult(await call(opMethod("provider/update"), { provider: provider.id, name: "Renamed", config_text: config(secondKey), version: 1 }), OPS["provider/update"].result).provider;
  expect(updated).toMatchObject({ version: 2, key_last4: "2222" });
  const second = await readSealed();
  expect(second.nonce).not.toEqual(first.nonce);
  expect(box.open(provider.id, second)).toBe(JSON.stringify({ ANTHROPIC_AUTH_TOKEN: secondKey }));
  expect(box.open(provider.id, { ciphertext: second.ciphertext, nonce: first.nonce })).toBeUndefined();
  expectError(await call(opMethod("provider/update"), { provider: provider.id, name: "stale", version: 1 }), "conflict");
  const page = await call(opMethod("provider/list"), {});
  expect(readResult(page, OPS["provider/list"].result).items).toEqual([updated]);
  expect(JSON.stringify(page)).not.toContain(secondKey);
  const menu = readResult(await call(opMethod("model/menu"), { provider: provider.id, device: ids.personalDevice, agent: modelAgent }), OPS["model/menu"].result);
  expect(menu).toMatchObject({ provider: provider.id, name: updated.name, items: [] });

  expectError(await call(opMethod("provider/remove"), { provider: provider.id, unexpected: true }), "invalid_params");
  expect((await call(opMethod("provider/remove"), { provider: provider.id })).result).toEqual({});
  const removed = await db.query("select secrets_ciphertext, secrets_nonce, key_last4, removed_at from providers where id = $1", [provider.id]);
  expect(removed.rows[0]).toEqual({ secrets_ciphertext: null, secrets_nonce: null, key_last4: null, removed_at: expect.any(Date) });
  expect((await watch(observer, "services", initial?.cursor)).reset).toBe(false);
  const replay = changes(observer.peer, "services");
  expect(replay.map(({ cursor }) => cursor.seq)).toEqual([2, 3]);
  expect(replay[0]?.raw.upserts).toEqual([jsonObject(updated)]);
  expect(replay[1]?.raw.removes).toEqual([provider.id]);
  expect(JSON.stringify(replay)).not.toContain(secondKey);
  const ledger = await db.query("select result from requests union all select to_jsonb(audit_log) from audit_log");
  expect(JSON.stringify(ledger)).not.toContain(firstKey);
  expect(JSON.stringify(ledger)).not.toContain(secondKey);

  async function readSealed() {
    const row = (await db.query("select secrets_ciphertext, secrets_nonce from providers where id = $1", [provider.id])).rows[0];
    if (!(row?.secrets_ciphertext instanceof Uint8Array) || !(row.secrets_nonce instanceof Uint8Array)) throw new Error("provider ciphertext not stored");
    return { ciphertext: row.secrets_ciphertext, nonce: row.secrets_nonce };
  }
});

test("model aliases are unique among active registrations within each provider", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { connect } = await providerFixture(cleanup);
  const { call } = await connect();
  const registerProvider = async (name: string) =>
    readResult(await call(opMethod("provider/create"), { name, request_id: name, agent: modelAgent, config_text: config(firstKey) }), OPS["provider/create"].result).provider.id;
  const register = (provider: string, name: string, requestId: string) => call(opMethod("model/create"), { ...modelFields, provider, name, request_id: requestId });
  const names = async (provider: string) =>
    readResult(await call(opMethod("model/menu"), { provider, agent: modelAgent, device: ids.personalDevice }), OPS["model/menu"].result).items.map((m) => m.name);
  const first = await registerProvider("First");
  const second = await registerProvider("Second");
  const snapshot = "deepseek-flash-2025-01-01";
  const alias = "deepseek-flash-latest";
  const original = readResult(await register(first, snapshot, "snapshot"), OPS["model/create"].result).model;
  expectError(await register(first, alias, "duplicate"), "name_taken");
  readResult(await register(second, alias, "another-provider"), OPS["model/create"].result);
  expect(await names(first)).toEqual([snapshot]);
  expect(await names(second)).toEqual([alias]);
  readResult(await call(opMethod("model/remove"), { model: original.id }), OPS["model/remove"].result);
  expect(await names(first)).toEqual([]);
  const replacement = readResult(await register(first, alias, "replacement"), OPS["model/create"].result).model;
  expect(replacement.id).not.toBe(original.id);
  expect(await names(first)).toEqual([alias]);
  expect(await names(second)).toEqual([alias]);
});

test("subscription menu pages the device probe and returns an empty group when it has no models", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { db, connect } = await providerFixture(cleanup);
  const { call } = await connect();
  const agent = { agent: modelAgent, name: "Claude Code", installed: true, installable: true, login: { state: "ok" as const }, checked_at: now };
  const first = { name: "opus", efforts: ["low", "high"], default_effort: "high", image_input: true };
  const last = { name: "fable", efforts: [], default_effort: null, image_input: false };
  const update = (models?: MenuModel[]) => db.transaction((tx) => replaceAgents(tx, ids.personalDevice, [{ ...agent, models }], new Date(now)));
  const menu = async (after?: string) =>
    readResult(await call(opMethod("model/menu"), { device: ids.personalDevice, agent: modelAgent, limit: 1, ...(after ? { after } : {}) }), OPS["model/menu"].result);

  await update([first, last]);
  const page = await menu();
  expect(page).toMatchObject({ provider: null, name: null, items: [first] });
  expect(page.next).toBe(first.name);
  const end = await menu(page.next);
  expect(end).toMatchObject({ provider: null, name: null, items: [last] });
  expect(end.next).toBeUndefined();
  const emptyGroup = { provider: null, name: null, items: [] };
  expect(await menu(last.name)).toEqual(emptyGroup);

  await update([last, { ...first, name: "sonnet" }]);
  expect(await menu(page.next)).toEqual(emptyGroup);

  for (const empty of [[], undefined]) {
    await update(empty);
    expect(await menu()).toEqual(emptyGroup);
  }
});
