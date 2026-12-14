// `launch_params` on a node's real control connection: answered for a launch in flight to that node or a session
// recorded on it, refused for anyone else's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { HubApp } from "../../../src/hub/app.js";
import { OPS } from "../../../src/ops/index.js";
import { ids } from "../../contract/fixtures.js";
import { FakeNode } from "../../contract/hub-peers.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { startTestApp } from "../support/app.js";

let harness: TestDatabase;
let app: HubApp;
let personal: FakeNode;
let linuxNode: FakeNode;
let next = 1;

beforeAll(async () => {
  harness = await openSchemaDatabase();
  app = await startTestApp(harness.db);
  personal = new FakeNode(() => app, ids.personalDevice, ids.personalHost);
  linuxNode = new FakeNode(() => app, ids.linuxDevice, ids.linuxHost);
});

afterAll(async () => {
  await personal.setConnected(false);
  await linuxNode.setConnected(false);
  await app.close();
  await harness.close();
});

async function ask(node: FakeNode, session: string, launch?: string): Promise<unknown> {
  const answer = node.waitFor("launch_params_result");
  await node.send({ type: "launch_params", id: `launch-params-${next++}`, session, ...(launch === undefined ? {} : { launch_id: launch }) });
  return answer;
}

describe("launch_params", () => {
  test("a session recorded on this node gets its parameters", async () => {
    expect(await ask(personal, ids.session)).toMatchObject({ ok: true, result: { env: {} } });
  });

  test("a session recorded on another node is refused", async () => {
    expect(await ask(linuxNode, ids.session)).toMatchObject({ ok: false, error: { name: "forbidden" } });
  });

  test("a launch in flight to this node is answered before its session is recorded", async () => {
    app.launches.add({ id: "launch-in-flight", device: ids.personalDevice, subdir: "packages/app", service: null, refs: [] });
    expect(await ask(personal, ids.missing, "launch-in-flight")).toMatchObject({ ok: true, result: { subdir: "packages/app", env: {} } });
  });

  test("a launch in flight to another node is refused", async () => {
    app.launches.add({ id: "launch-elsewhere", device: ids.personalDevice, subdir: null, service: null, refs: [] });
    expect(await ask(linuxNode, ids.missing, "launch-elsewhere")).toMatchObject({ ok: false, error: { name: "forbidden" } });
  });
  test("Codex secrets require an active bound launch, and go to an environment variable, never argv", async () => {
    const key = "test-Codex-api-key-4302";
    const result = await app.gateway.calls.call({ kind: "client", client: ids.ownerClient, device: ids.personalDevice }, "provider/create", {
      request_id: "create-codex",
      agent: "codex",
      name: "Native responses",
      config_text: `[model_providers.fixture]\nname="fixture"\nbase_url="https://provider.invalid/v1/responses"\nexperimental_bearer_token="${key}"`,
    });
    if (!result.outcome.ok) throw new Error(result.outcome.error);
    const { provider: service } = OPS["provider/create"].result.parse(result.outcome.value);
    const added = await app.gateway.calls.call({ kind: "client", client: ids.ownerClient, device: ids.personalDevice }, "model/create", {
      provider: service.id,
      request_id: "codex-model",
      name: "native-model",
      context_window: 65536,
      efforts: ["low", "high"],
      default_effort: "low",
      image_input: true,
    });
    expect(added.outcome.ok).toBe(true);
    const launch = "codex-launch";
    await harness.db.query("update sessions set service_id = $2 where id = $1", [ids.session, service.id]);
    try {
      app.launches.add({ id: launch, device: ids.personalDevice, agent: "codex", subdir: "docs", service: service.id, refs: [] });
      expect(await ask(linuxNode, ids.session, launch)).toMatchObject({ ok: false, error: { name: "forbidden" } });
      expect(await ask(personal, ids.session, launch)).toMatchObject({
        ok: true,
        result: {
          subdir: "docs",
          scrub: expect.arrayContaining(["OPENAI_API_KEY", "OPENAI_BASE_URL", "COVE_MODEL_API_KEY"]),
          model_catalog: {
            models: [
              expect.objectContaining({
                slug: "native-model",
                context_window: 65536,
                supported_reasoning_levels: [
                  { effort: "low", description: "low" },
                  { effort: "high", description: "high" },
                ],
                default_reasoning_level: "low",
                input_modalities: ["text", "image"],
              }),
            ],
          },
          env: { COVE_MODEL_API_KEY: key },
          args: expect.arrayContaining([
            'model_providers.fixture.base_url="https://provider.invalid/v1"',
            'model_providers.fixture.env_key="COVE_MODEL_API_KEY"',
            'shell_environment_policy.exclude=["COVE_MODEL_API_KEY"]',
          ]),
        },
      });
      const response = await ask(personal, ids.session, launch);
      expect(JSON.stringify(response).split(key).length).toBe(2);
      expect(await ask(personal, ids.missing, launch)).toMatchObject({ ok: false, error: { name: "forbidden" } });
      app.launches.remove(launch);
      expect(await ask(personal, ids.session, launch)).toMatchObject({ ok: false, error: { name: "forbidden" } });
      expect(await ask(personal, ids.session)).toMatchObject({ ok: false, error: { name: "forbidden" } });
    } finally {
      await harness.db.query("update sessions set service_id = null where id = $1", [ids.session]);
    }
  });
});
