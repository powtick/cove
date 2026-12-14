import { expect, test } from "bun:test";
import { parseHubRunArgs } from "../../src/hub/boot/command.js";
import { OPS, type OpName } from "../../src/ops/index.js";
import { readProcessEnv } from "../../src/shared/env.js";
import { ids } from "../contract/fixtures.js";
import { openSchemaDatabase } from "../db/database.js";
import { startTestApp } from "./support/app.js";

test("COVE_HUB_MODULES distinguishes an unset list, an empty list and comma-separated names", () => {
  expect(readProcessEnv({}).hub.modules).toBeUndefined();
  expect(readProcessEnv({ COVE_HUB_MODULES: "" }).hub.modules).toEqual([]);
  expect(readProcessEnv({ COVE_HUB_MODULES: " push, ,schedules " }).hub.modules).toEqual(["push", "schedules"]);
});

test("hub run collects repeated --module flags and accepts an explicit empty list", () => {
  expect(parseHubRunArgs(["run"])).toEqual({ ok: true, values: {} });
  expect(parseHubRunArgs(["run", "--module", "push", "--module", "im"])).toEqual({ ok: true, values: { modules: ["push", "im"] } });
  expect(parseHubRunArgs(["run", "--module", ""])).toEqual({ ok: true, values: { modules: [] } });
  expect(parseHubRunArgs(["run", "--module"])).toEqual({ ok: false, error: "--module needs a value" });
});

test("every disabled operation is refused before dispatch or idempotency, core calls still work", async () => {
  await using database = await openSchemaDatabase();
  const app = await startTestApp(database.db, { modules: [] });
  const who = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;
  try {
    for (const op of Object.keys(OPS).filter((name): name is OpName => Object.hasOwn(OPS, name))) {
      const module = OPS[op].module;
      if (module) expect((await app.gateway.calls.call(who, op, {})).outcome).toEqual({ ok: false, error: "module_disabled", data: { module } });
    }
    expect((await app.gateway.calls.call(who, "domain/update_settings", { key: "backup" })).outcome).toMatchObject({ error: "module_disabled", data: { module: "backup" } });
    expect((await app.gateway.calls.call(who, "domain/get", {})).outcome.ok).toBe(true);
  } finally {
    await app.close();
  }
});
