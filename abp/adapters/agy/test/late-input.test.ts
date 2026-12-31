import { expect, test } from "bun:test";
import { decoderName, resolveProfile } from "@agent-bridge/adapter";
import { blankSession, decodeSnapshot } from "@agent-bridge/conformance";
import { agy, transcriptPath } from "../src/index.js";
import { draft, first, launch, pasted, screen } from "./startup-world.js";

async function submitted(next = "next") {
  const api = await launch();
  const { world, session, show, send, typed } = api;
  await show(screen("ready"));
  await show(pasted);
  await send("next", next);
  await show(screen("ready"));
  await world.advance(15000);
  await show(draft(next));
  expect(typed().match(/\r/g)).toHaveLength(2);
  const path = transcriptPath("/path/to/user", "conv");
  async function append(...texts: string[]) {
    await world.hook("agy", { hookEventName: "SessionStart", conversationId: "conv", transcriptPath: path, lastUserInput: first }, session);
    for (const [index, text] of texts.entries())
      await world.append(path, {
        step_index: index,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-18T23:27:32Z",
        content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>`,
      });
  }
  async function replay() {
    const profile = resolveProfile(agy, { form: "terminal", agent_version: "1.6.6" });
    const decoder = agy.forms.terminal!.decoder({ profile, name: decoderName(agy, "terminal") });
    const raw = await world.store.readRaw(session);
    return decodeSnapshot(decoder, blankSession(session, "terminal", { id: "agy", support: "supported" }), raw).items.filter((i) => i.body.type === "user_message");
  }
  return { ...api, append, replay, messages: () => api.view().items.filter((i) => i.body.type === "user_message") };
}

const delivered = (id: string) => ({ body: { origin: "client", input_id: id }, ext: { _test: { id } } });
test.each([
  ["first", "next"],
  ["next", "first"],
])("different late texts keep both ids and extensions in order %s then %s", async (a, b) => {
  const { append, replay, messages, view } = await submitted();
  await append(...[a, b].map((id) => (id === "first" ? first : id)));
  const expected = [delivered(a), delivered(b)];
  expect(messages()).toMatchObject(expected);
  expect(await replay()).toMatchObject(expected);
  expect(view().inputs).toHaveLength(0);
});
test.each(["next", first])("a lone follower gets its own id for %s", async (body) => {
  const { append, replay, messages, view } = await submitted(body);
  await append(body);
  expect(messages()).toMatchObject([delivered("next")]);
  expect(await replay()).toMatchObject([delivered("next")]);
  expect(view().inputs).toMatchObject([{ id: "first", state: "unknown" }]);
});
test.each(["cancel", "expire"])("%s ends the late match in live decoding and replay", async (action) => {
  const { phone, world, session, append, replay, messages } = await submitted();
  if (action === "cancel") await phone.call("input/cancel", { session, input_id: "first" });
  else await world.advance(600000);
  await append("next", first);
  const expected = [delivered("next"), { body: { origin: "terminal" } }];
  expect(messages()).toMatchObject(expected);
  expect(await replay()).toMatchObject(expected);
});
function preview(text: string, steer: boolean) {
  const frame = screen("working");
  const lines = [...frame.lines];
  lines[14] = steer ? `▸ ${text}` : `▸ ${text} (Alt+M to send immediately)`;
  if (steer) lines.splice(15, 0, "  ⎿  Sending to agent...");
  return { ...frame, lines: lines.slice(0, frame.rows) };
}
test.each([false, true])("a delayed preview cannot claim another write or suspend its deadline (steer %p)", async (steer) => {
  const { show, view, world, append, messages } = await submitted();
  await show(preview(first, steer));
  const next = () => view().inputs.find((i) => i.id === "next");
  expect(next()?.native).toBeUndefined();
  await world.advance(15000);
  expect(next()).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  await append(first, "next");
  expect(messages()).toMatchObject([delivered("first"), delivered("next")]);
});
test("a shortened preview that identifies the follower still transfers native ownership", async () => {
  const { show, view } = await submitted("next message that is long");
  await show(preview("next message...", false));
  expect(view().inputs.find((i) => i.id === "next")).toMatchObject({ state: "queued", native: true });
});

test("the original release deadline still applies after the second submission", async () => {
  const { append, replay, messages, world } = await submitted();
  await world.advance(599999);
  await append(first, "next");
  const expected = [delivered("first"), delivered("next")];
  expect(messages()).toMatchObject(expected);
  expect(await replay()).toMatchObject(expected);
});

test("an ambiguous truncated row cannot suspend the follower's deadline", async () => {
  const { show, view, world } = await submitted("startup prompt");
  await show(preview("startup pro...", false));
  expect(view().inputs.find((i) => i.id === "next")?.native).toBeUndefined();
  await world.advance(15000);
  expect(view().inputs.find((i) => i.id === "next")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
});
