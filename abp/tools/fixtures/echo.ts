/**
 * Writes the echo fixtures (`fixtures/echo/1.0.0/<scenario>/`) by driving a
 * bridge with scripted inputs: the bridge's inputs become `bridge.jsonl`,
 * what it stored becomes `raw.jsonl` and `term.cast`, the decoder's items
 * `expected.items.jsonl`, the timeline at the end `expected.state.json`, and
 * what it wrote to the agent `expected.writes.jsonl`.
 * Echo is a fake agent, so its fixtures are synthetic by design.
 *
 *   bun tools/fixtures/echo.ts
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decoderName, resolveProfile } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { type BridgeInput, BridgeInputSchema, type BridgeOutput, exportSession } from "@agent-bridge/bridge";
import { agentWrites, blankSession, decodeItems, echoScript, stateFromEvents, World } from "@agent-bridge/conformance";
import { screenFromText } from "@agent-bridge/term";

const ROOT = join(import.meta.dir, "../../fixtures/echo/1.0.0");

interface Scenario {
  readonly name: string;
  readonly description: string;
  run(world: World): Promise<string>;
}

const scenarios: Scenario[] = [
  {
    name: "terminal-turn",
    description:
      "A terminal turn: session start with a record file, the OSC 7501 probe answered, a prompt from a client typed and delivered, a tool call and its result, a permission held and answered by the client, a reply, and the end of the turn.",
    async run(world) {
      const session = await echoScript.start(world);
      await world.output(session, "\x1b]7501;?\x07> ");
      await world.screen(session, screenFromText(40, 3, "echo 1.0.0\n> "));
      const phone = await world.connect("phone");
      await phone.subscribe(session, { terminal: true });
      await phone.call("session/prompt", { session, input_id: "in-1", parts: [{ type: "text", text: "list the files" }], ext: { _example: { from: "phone" } } });
      await echoScript.deliver!(world, session);
      await world.output(session, "\x1b]7501;state=working\x07working…\r\n");
      await echoScript.toolCall!(world, session, "c1", "ls");
      const { interaction } = await echoScript.permission!(world, session, "ls");
      const shown = phone.snapshot(session).interactions.find((i) => i.id === interaction)!;
      await phone.call("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: "allow" });
      await echoScript.toolResult!(world, session, "c1", "a.txt\nb.txt");
      await echoScript.reply!(world, session, "Two files: a.txt and b.txt.", { id: "m1" });
      await echoScript.endTurn!(world, session);
      await world.output(session, "\x1b]7501;state=idle\x07> ");
      return session;
    },
  },
  {
    name: "rewind",
    description: "Three turns typed at the terminal, then a rewind in the agent to before the second one: a new epoch with only the first turn.",
    async run(world) {
      const session = await echoScript.start(world);
      for (const n of [1, 2, 3]) {
        await echoScript.deliver!(world, session, `question ${n}`);
        await echoScript.reply!(world, session, `answer ${n}`, { id: `m${n}` });
        await echoScript.endTurn!(world, session);
      }
      await echoScript.rewind!(world, session, "t2");
      return session;
    },
  },
];

const jsonl = (values: readonly unknown[]) => values.map((v) => `${JSON.stringify(v)}\n`).join("");

for (const scenario of scenarios) {
  const world = new World({ adapters: [echo] });
  const inputs: BridgeInput[] = [];
  const outputs: BridgeOutput[] = [];
  world.bridge.onInput((input) => inputs.push(input));
  world.bridge.onOutput((output) => outputs.push(output));
  const session = await scenario.run(world);
  await world.settle();
  const dir = join(ROOT, scenario.name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exported = await exportSession(world.store, session);
  if (!exported.ok) throw new Error(exported.error);
  const raw = await world.store.readRaw(session);
  const profile = resolveProfile(echo, { form: "terminal", agent_version: "1.0.0" });
  const items = decodeItems(
    echo.forms.terminal.decoder({ profile, name: decoderName(echo, "terminal") }),
    blankSession(`fixture:echo/1.0.0/${scenario.name}`, "terminal", { id: "echo", version: "1.0.0", support: profile.status }),
    raw,
  );
  const { epoch } = await world.store.head(session);
  const state = stateFromEvents(await world.store.readEvents(session, epoch));
  writeFileSync(
    join(dir, "meta.json"),
    `${JSON.stringify({ agent: "echo", agent_version: "1.0.0", source: "terminal", description: scenario.description, home: world.home, hook_token: world.token }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "bridge.jsonl"), jsonl(inputs.map((i) => BridgeInputSchema.encode(i))));
  writeFileSync(join(dir, "raw.jsonl"), exported.value["raw.jsonl"]);
  if (exported.value["term.cast"] !== undefined) writeFileSync(join(dir, "term.cast"), exported.value["term.cast"]);
  writeFileSync(join(dir, "expected.items.jsonl"), jsonl(items));
  writeFileSync(join(dir, "expected.state.json"), `${JSON.stringify(state, null, 2)}\n`);
  writeFileSync(join(dir, "expected.writes.jsonl"), jsonl(agentWrites(outputs)));
  console.log(`${scenario.name}: ${inputs.length} inputs, ${raw.length} raw records, ${items.length} items`);
}
