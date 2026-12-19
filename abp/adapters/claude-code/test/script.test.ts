import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { loadFixture, scriptKit, World } from "@agent-bridge/conformance";
import { utf8Decode } from "@agent-bridge/protocol";

import { nodeFs, ROOT } from "../../../tools/fixtures/node-fs.js";
import script from "./script.js";

async function start(scenario: string) {
  const root = join(ROOT, "fixtures", "claude-code");
  const version = readdirSync(root).sort().at(-1)!;
  const fixtures = ["prompt-and-answer", scenario].map((name) => {
    const loaded = loadFixture(nodeFs, join(root, version, name));
    if (!loaded.ok) throw new Error(loaded.error);
    return loaded.value;
  });
  const replay = script(scriptKit("claude-code", version, fixtures));
  const world = new World({ adapters: [replay.agent] });
  const session = await replay.start(world);
  const client = await world.connect("phone");
  await client.subscribe(session);
  await replay.background!(world, session, scenario, "start");
  return { world, session, client, replay };
}

test("the client distinguishes an absent id from a known nested child without typing", async () => {
  const { world, session, client, replay } = await start("subagent-nested");
  await replay.background!(world, session, "subagent-nested", "finish");
  const child = client.snapshot(session).session.state.subagents!.find((entry) => entry.parent)!;
  const send = (agent: string) => client.fails("session/agent_message", { session, agent, text: "continue" });
  expect(await send("absent")).toBe("unknown_subagent");
  expect(await send(child.id)).toBe("invalid_target");
  expect(world.typed(session)).toBe("");
});

test("the queued command in the recorded child transcript takes the client's text", async () => {
  const { world, session, client, replay } = await start("subagent-message");
  const text = 'Send "ready"\nfrom the child \\ only.';
  const agent = client.snapshot(session).session.state.subagents![0]!.id;
  const request = client.send({ method: "session/agent_message", params: { session, agent, text } });
  await world.settle();
  await replay.background!(world, session, "subagent-message", "finish", text);
  expect(client.answers.get(request)).toEqual({ ok: true, value: { state: "queued" } });
  const queued = [...world.files].flatMap(([path, data]) => {
    if (!path.includes("/subagents/")) return [];
    return utf8Decode(data)
      .trim()
      .split("\n")
      .flatMap((line) => {
        const { attachment } = JSON.parse(line);
        return attachment?.type === "queued_command" && attachment.isMeta !== true ? [attachment.prompt] : [];
      });
  });
  expect(queued).toEqual([text]);
});
