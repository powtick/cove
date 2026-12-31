import { expect, test } from "bun:test";
import type { InputContext, Observation, Step, TextInputRequest } from "@agent-bridge/adapter";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { input, parseScreen } from "../src/index.js";
import { draft, first, launch, pasted, ready, screen } from "./startup-world.js";

const edited = (name: string, ...edits: [RegExp, string][]): ScreenSnapshot => {
  const s = screen(name);
  return { ...s, lines: s.lines.map((l) => edits.reduce((line, [from, to]) => line.replace(from, to), l)) };
};

const ctx = () => ({ wait_for_prompt: true }) as InputContext;
const text = (text: string): TextInputRequest => ({ input_id: "in-1", text, parts: [{ type: "text", text }] });
const obs = (snapshot: ScreenSnapshot): Observation => ({
  now_ms: 0,
  bracketed_paste: true,
  screen: snapshot,
  screen_state: parseScreen(snapshot),
  screen_changed: true,
  cancelled: false,
  timed_out: false,
});
const acts = (step: Step) =>
  step.type === "do"
    ? step.actions.map((a) => (a.type === "keys" ? `keys:${a.keys.map((k) => (k.alt ? "alt+" : "") + k.key)}` : a.type === "paste" || a.type === "type" ? `${a.type}:${a.text}` : a.type))
    : [];

test("screen verification accepts the 1.6.6 paste markers only with the expected line or code point count", () => {
  for (const [name, body] of [
    ["paste-lines", Array.from({ length: 40 }, (_, i) => `line number ${i}`).join("\n")],
    ["paste-chars", "😀".repeat(1200)],
  ] as const) {
    const s = input.prompt!(ctx(), text(body));
    expect(acts(s.step(obs(screen("ready"))))).toEqual([`paste:${body}`]);
    expect(s.step(obs(edited(name, [/40 lines|1200 chars/, "41 lines"]))).type).toBe("wait");
    expect(acts(s.step(obs(screen(name))))).toEqual(["keys:enter"]);
  }
});

test("a steer waits for the wrapped draft before sending Alt+M", () => {
  const s = input.steer!(ctx(), text("整理这段文字"));
  expect(acts(s.step(obs(screen("working"))))).toEqual(["paste:整理这段文字"]);
  expect(s.step(obs(screen("working"))).type).toBe("wait");
  const snapshot = screen("draft");
  const wrapped = { ...snapshot, lines: snapshot.lines.flatMap((l) => (l.startsWith("> ") ? ["> 整理这段", "  文字"] : [l])) };
  expect(acts(s.step(obs(wrapped)))).toEqual(["keys:alt+m"]);
});

test("a scrolled draft must still show the end of the paste", () => {
  const strategy = input.prompt!(ctx(), text("first\nsecond\nlast"));
  const s = screen("draft");
  const clipped = (line: string) => ({ ...s, lines: s.lines.flatMap((l) => (l.startsWith("> ") ? ["> ↑ 2 more lines", `  ${line}`] : [l])) });
  expect(acts(strategy.step(obs(screen("ready"))))).toEqual(["paste:first\nsecond\nlast"]);
  expect(strategy.step(obs(clipped("second"))).type).toBe("wait");
  expect(acts(strategy.step(obs(clipped("last"))))).toEqual(["keys:enter"]);
});

test("only the expected text and current image count can authorize submission", () => {
  const request: TextInputRequest = {
    input_id: "in-1",
    parts: [
      { type: "text", text: "what is this?" },
      { type: "image", ref: "img", mime: "image/png" },
    ],
    text: "what is this? /path/to/repo/.uploads/img",
    attachments: { img: "/path/to/repo/.uploads/img" },
  };
  const attached = edited("image-draft", [/^> What is this image.*/, "> what is this?"]);
  const check = input.prompt!(ctx(), request);
  expect(acts(check.step(obs(screen("ready"))))).toEqual(["paste:what is this?", "type: ", "paste:/path/to/repo/.uploads/img"]);
  expect(check.step(obs(edited("image-attached", [/^> Auto mode: .*/, "> what is this?"]))).type).toBe("wait");
  expect(check.step(obs(screen("image-draft"))).type).toBe("wait");
  expect(check.step(obs(edited("image-draft", [/^> What is this image.*/, "> what is this?"], [/1 media/, "2 media"]))).type).toBe("wait");
  expect(acts(check.step(obs(attached)))).toEqual(["keys:enter"]);
});
const multiline = (rows: string[]) => ({ ...pasted, lines: pasted.lines.flatMap((l) => (l.startsWith("> ") ? rows.map((row, i) => `${i ? "  " : "> "}${row}`) : [l])).slice(0, pasted.rows) });

test.each([
  [first, "startupprobe"],
  [first, "startup  probe"],
  ["[Image #1]", "[Image #1][Image #1]"],
])("wrong text cannot authorize %s when the draft reads %s", async (body, visible) => {
  const { show, typed } = await launch(body);
  await show(screen("ready"));
  await show(draft(visible));
  expect(typed()).not.toEndWith("\r");
  await show(draft(body));
  expect(typed()).toEndWith("\r");
});

test("hidden rows cannot exceed the number of rows in the intended paste", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => `item-${i}`);
  const { show, typed, world } = await launch(rows.join("\n"));
  await show(screen("ready"));
  await world.advance(3000);
  await show(multiline(["↑ 11 more lines", ...rows.slice(-8)]));
  expect(typed()).not.toEndWith("\r");
});

const body = "one\ntwo\nthree";
const initial = "\x1b[200~one\rtwo\rthree\x1b[201~";
test("an old empty frame never authorizes a second multiline paste", async () => {
  const { show, world, typed, view } = await launch(body);
  await show(screen("ready"));
  await world.advance(3000);
  expect(typed()).toBe(initial);
  await world.advance(6000);
  await show(multiline(body.split("\n")));
  expect(typed()).toBe(initial);
  expect(view().inputs[0]).toMatchObject({ state: "unknown", error: { name: "paste_unconfirmed" } });
});

test("clear a multiline prefix in verified steps, repaste only after empty, and submit once", async () => {
  const { show, world, typed, send } = await launch(body);
  await show(screen("ready"));
  await send("next");
  await show(multiline(["one", "two"]));
  await world.advance(3000);
  expect(typed()).toBe(`${initial}\x15`);
  await show(draft("one"));
  expect(typed()).toBe(`${initial}\x15\x15`);
  await show(ready);
  expect(typed()).toBe(`${initial}\x15\x15${initial}`);
  await show(multiline(body.split("\n")));
  expect(typed()).toBe(`${initial}\x15\x15${initial}\r`);
  await show(screen("ready"));
  await world.advance(15000);
  expect(typed()).toEndWith("\x1b[200~next\x1b[201~");
});

test("a personal edit during a multiline clear never receives another key", async () => {
  const { show, world, typed } = await launch(body);
  await show(screen("ready"));
  await show(multiline(["one", "two"]));
  await world.advance(3000);
  await show(draft("other text"));
  await world.advance(3000);
  expect(typed()).toBe(`${initial}\x15`);
});

test("unbracketed line breaks are never written before paste mode is enabled", async () => {
  const { show, world, session, typed } = await launch(body, false);
  await show(screen("ready"));
  await world.advance(500);
  expect(typed()).toBe("");
  await world.output(session, "\x1b[?2004h");
  expect(typed()).toBe(initial);
});

test("a terminal that never enables bracketed paste gets no raw newlines", async () => {
  const { show, world, typed, view } = await launch(body, false);
  await show(screen("ready"));
  await world.advance(30000);
  expect(typed()).toBe("");
  expect(view().inputs[0]).toMatchObject({ state: "failed", error: { name: "paste_unavailable" } });
});

test("turning off bracketed paste during clear prevents the replacement", async () => {
  const { show, world, session, typed } = await launch(body);
  await show(screen("ready"));
  await show(draft("one"));
  await world.advance(3000);
  await world.output(session, "\x1b[?2004l");
  await show(ready);
  await world.advance(6000);
  expect(typed()).toBe(`${initial}\x15`);
});

test("a late image count cannot cause a duplicate path to be pasted", async () => {
  const { show, world, phone, session, typed } = await launch();
  await show(screen("ready"));
  await show(pasted);
  await show(screen("ready"));
  await world.advance(15000);
  await phone.call("session/prompt", { session, input_id: "img", parts: [{ type: "image", ref: "one.png", mime: "image/png" }] });
  await world.advance(5000);
  const img = edited("image-draft", [/^> What.*/, ">"]);
  await show(img);
  await show({ ...img, lines: img.lines.map((x) => x.replace("1 media", "2 media")) });
  expect(typed().match(/one\.png/g)).toHaveLength(1);
  expect(typed().match(/\r/g)).toHaveLength(2);
});

test("a delayed first multiline frame still authorizes one submission without replacement", async () => {
  const { show, world, typed } = await launch(body);
  await show(screen("ready"));
  await world.advance(3000);
  await show(multiline(body.split("\n")));
  expect(typed()).toBe(`${initial}\r`);
});
