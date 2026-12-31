import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeCode } from "@agent-bridge/adapter-claude-code";
import { codex } from "@agent-bridge/adapter-codex";
import type { InputPart } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { World } from "../src/index.js";

for (const agent of [codex, claudeCode]) {
  const id = agent.id;
  const screen = (name: string): ScreenSnapshot => JSON.parse(readFileSync(join(import.meta.dir, "../../../adapters", id, "test/screens", `${name}.json`), "utf8"));
  test.each([false, true])(`${id} keeps its hold on an interrupted attachment or unconfirmed write (staging %p)`, async (stage) => {
    const world = new World({
      adapters: [agent],
      config: { allow_untested_writes: true, startup_timeout_ms: 10000, lifecycle: { agents: [{ id, version: agent.manifest.tested.at(-1)! }] } },
      launch: () => ({ ok: true, run: "one", terminal: { writable: true, cols: 100, rows: 30, screen: true } }),
    });
    const phone = await world.connect("phone");
    const created = (await phone.call("session/create", { agent: id, idempotency_key: "new" })) as { session: { id: string } };
    const session = created.session.id;
    await phone.subscribe(session);
    await world.output(session, "\x1b[?2004h");
    await world.screen(session, screen("ready"));
    const parts: InputPart[] = [{ type: "text", text: "hello" }];
    if (stage) parts.push({ type: "attachment", name: "s.txt", ref: "s.txt" });
    const req = phone.send({ method: "session/prompt", params: { session, input_id: "first", parts } });
    if (stage) await world.bridge.onScreen(session, screen("trust"));
    await world.settle();
    if (!stage) await world.advance(15000);
    const view = phone.snapshot(session);
    expect(phone.answers.get(req)?.ok).toBe(true);
    expect(view.session.queue_paused).toEqual({ input_id: "first", reason: stage ? "send_failed" : "delivery_unknown" });
    expect(view.inputs[0]).toMatchObject({ state: stage ? "failed" : "unknown", error: { name: stage ? "dialog_open" : "timed_out" } });
  });
}
