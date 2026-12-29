import { describe, expect, test } from "bun:test";

import { defineAgent, resolveProfile } from "@agent-bridge/adapter";
import { screenFromText } from "@agent-bridge/term";
import { capabilityCases, echoScript, World } from "../src/index.js";

describe("capability suites on echo", () => {
  for (const c of capabilityCases(echoScript)) {
    if (c.skip !== undefined) {
      test.skip(`${c.card}: ${c.title} (${c.skip})`, () => undefined);
      continue;
    }
    test(`${c.card}: ${c.title}`, async () => {
      await c.run();
      expect(true).toBe(true);
    });
  }
});

test("a tested release can fall outside one card's version range", () => {
  const agent = defineAgent({
    ...echoScript.agent,
    manifest: { supported: { min: "1.0.0", below: "2.0.0" }, tested: ["1.0.0", "1.1.0"] },
    capabilities: { ...echoScript.agent.capabilities, "session.prompt@1": { requires: ["terminal.write"], versions: { below: "1.1.0" } } },
  });
  const prompt = (version: string) => capabilityCases({ ...echoScript, agent, version }).find((c) => c.card === "session.prompt@1")!;
  expect(prompt("1.0.0").skip).toBeUndefined();
  expect(prompt("1.1.0").skip).toContain("1.1.0");
  const profile = resolveProfile(agent, { form: "terminal", terminal_readable: true, terminal_writable: true, agent_version: "1.1.0" });
  expect(profile.status).toBe("supported");
  expect(profile.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["untested_version"]);
});

async function nativeSession() {
  const agent = defineAgent({
    ...echoScript.agent,
    capabilities: { ...echoScript.agent.capabilities, "session.queue@1": { requires: ["terminal.write"], params: { recall: "all", interrupt: "return", joins: "next_turn" } } },
  });
  const world = new World({ adapters: [agent] });
  const session = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(session);
  const screen = (text: string) => world.screen(session, screenFromText(80, 24, text));
  const prompt = (id: string) => phone.call("session/prompt", { session, input_id: id, parts: [{ type: "text", text: id }] });
  await echoScript.deliver!(world, session, "first");
  await screen("> draft");
  await prompt("A");
  await prompt("B");
  expect(world.typed(session)).toBe("");
  await screen(">");
  expect(world.typed(session)).toBe("A\tB\t");
  await screen("queued: A\nqueued: B\n>");
  return { world, session, phone, screen, prompt };
}

test("native queue survives a long tool and reattachment without a second write", async () => {
  const { world, session, phone } = await nativeSession();
  await world.advance(700_000);
  const run = phone.snapshot(session).session.run!.id;
  const second = world.restart();
  await second.open({ ...world.specs.get(session)!, reattach: { run } });
  await second.screen(session, screenFromText(80, 24, "queued: A\nqueued: B\n>"));
  const desk = await second.connect("desk");
  const state = await desk.subscribe(session);
  expect(state.inputs).toMatchObject([
    { id: "A", native: true, state: "queued" },
    { id: "B", native: true, state: "queued" },
  ]);
  expect(state.session.queue_paused).toBeUndefined();
  expect(second.typed(session)).toBe("");
  await echoScript.deliver!(second, session, "A");
  expect(desk.snapshot(session).inputs.map((i) => i.id)).toEqual(["B"]);
});

test("group edit needs explicit consent and a verified draft", async () => {
  const { world, session, phone, screen } = await nativeSession();
  const params = { session, input_id: "B" };
  expect(await phone.fails("input/cancel", params)).toBe("input_not_editable");
  expect(world.typed(session)).toEndWith("B\t");
  const request = phone.send({ method: "input/cancel", params: { ...params, all: true } });
  await world.settle();
  expect(world.typed(session)).toEndWith("\x1b[A");
  await screen("> A B");
  expect(world.typed(session)).toEndWith("\x15");
  await screen(">");
  expect(phone.answers.get(request)).toMatchObject({ ok: true, value: { returned: [{ id: "A" }, { id: "B" }] } });
  expect(phone.snapshot(session).inputs).toEqual([]);
});
