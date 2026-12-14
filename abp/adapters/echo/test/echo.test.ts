import { expect, test } from "bun:test";
import { resolveProfile } from "@agent-bridge/adapter";
import type { Event, RawRecord } from "@agent-bridge/protocol";
import { screenFromText } from "@agent-bridge/term";

import { echo, echoDecoder } from "../src/index.js";

const AT = "2026-01-01T00:00:00.000Z";
let seq = 0;
const hook = (label: string, data: object = {}): RawRecord => ({ seq: ++seq, channel: "hook", label, observed_at: AT, data: { text: JSON.stringify(data) } });
const line = (data: object): RawRecord => ({ seq: ++seq, channel: "transcript", observed_at: AT, data: { text: JSON.stringify(data) } });
const input = (data: object): RawRecord => ({ seq: ++seq, channel: "input", label: "prompt", observed_at: AT, data: { text: JSON.stringify(data) } });

test("prompts start turns, matched to the bridge's input with its ext; tool calls and results are one item", () => {
  const decoder = echoDecoder("echo/terminal");
  const events: Event[] = [];
  const feed = (r: RawRecord) => events.push(...decoder.decode(r).events);
  feed(input({ kind: "prompt", input_id: "i1", text: "hi", ext: { _a: 1 } }));
  feed(hook("UserPromptSubmit", { prompt: "hi" }));
  feed(line({ type: "tool_call", id: "c1", name: "ls" }));
  feed(line({ type: "tool_result", id: "c1", output: "a b" }));
  feed(hook("Stop"));
  const started = events.find((e) => e.type === "turn_started") as { turn: { input?: string; ext?: unknown } };
  expect([started.turn.input, started.turn.ext]).toEqual(["i1", { _a: 1 }]);
  const message = events.find((e) => e.type === "item_added" && (e as { item: { body: { type: string } } }).item.body.type === "user_message") as {
    item: { ext?: unknown; body: { input_id?: string } };
  };
  expect([message.item.body.input_id, message.item.ext]).toEqual(["i1", { _a: 1 }]);
  const call = events.filter((e) => (e as { item?: { id: string } }).item?.id === "c1").map((e) => [e.type, (e as { item: { final: boolean } }).item.final]);
  expect(call).toEqual([
    ["item_added", false],
    ["item_updated", true],
  ]);
  expect(events.at(-2)).toMatchObject({ type: "turn_updated", turn: { status: "completed" } });
});

test("an answer line the bridge read after the Stop hook belongs to the turn Stop ended; the next prompt starts a new one", () => {
  const decoder = echoDecoder("echo/terminal");
  const events: Event[] = [];
  const feed = (r: RawRecord) => events.push(...decoder.decode(r).events);
  feed(hook("UserPromptSubmit", { prompt: "hello" }));
  // Echo wrote its answer, then called the Stop hook; the record file was read after the hook.
  feed(hook("Stop"));
  feed(line({ type: "agent", id: "m1", text: "echo: hello" }));
  const turns = () => events.filter((e) => e.type === "turn_started").map((e) => (e as { turn: { id: string } }).turn.id);
  const states = () =>
    events
      .filter((e) => e.type === "session_updated")
      .map((e) => (e as { patch: { state?: { activity: string } } }).patch.state?.activity)
      .filter(Boolean);
  expect(turns()).toEqual(["t1"]);
  expect((events.at(-1) as { item: { turn: string; fallback: string } }).item).toMatchObject({ turn: "t1", fallback: "echo: hello" });
  expect(states().at(-1)).toBe("idle");
  feed(hook("UserPromptSubmit", { prompt: "again" }));
  feed(line({ type: "agent", id: "m2", text: "echo: again" }));
  feed(hook("Stop"));
  expect(turns()).toEqual(["t1", "t2"]);
  expect((events.find((e) => (e as { item?: { id: string } }).item?.id === "m2") as { item: { turn: string } }).item.turn).toBe("t2");
});

test("a rewind to a known turn is reported; deltas stream only for items still open", () => {
  const decoder = echoDecoder("echo/terminal");
  decoder.decode(hook("UserPromptSubmit", { prompt: "one" }));
  decoder.decode(line({ type: "agent", id: "m", text: "", final: false }));
  expect(decoder.decode(line({ type: "agent_delta", id: "m", append: "x" })).streams).toEqual([{ item: "m", field: "text", append: "x" }]);
  decoder.decode(hook("Stop"));
  expect(decoder.decode(line({ type: "rewind", to: "t1" })).rewind).toEqual({ to: "t1" });
  expect(decoder.decode(line({ type: "rewind", to: "t9" })).rewind).toBeUndefined();
});

test("the screen parser finds dialogs by option text and the input box", () => {
  const parser = echo.forms.terminal.sources.screen!.parser({ profile: resolveProfile(echo, { form: "terminal" }) });
  const dialog = parser.parse(screenFromText(40, 2, "[p1] Allow rm? [y/a/n]"));
  expect(dialog.dialog?.options.map((o) => [o.id, o.persists ?? false])).toEqual([
    ["allow", false],
    ["always", true],
    ["deny", false],
  ]);
  expect(parser.parse(screenFromText(40, 2, "> draft")).input).toEqual({ ready: true, empty: false, text: "draft" });
});

test("a tested version gets everything echo declares in a writable terminal with hooks", () => {
  const profile = resolveProfile(echo, {
    form: "terminal",
    agent_version: "1.0.0",
    terminal_readable: true,
    terminal_writable: true,
    screen: true,
    installed_hooks: ["SessionStart", "UserPromptSubmit", "PermissionRequest", "Stop", "SessionEnd"],
    hold_hooks: true,
  });
  expect(profile.withheld.filter((w) => Object.hasOwn(echo.capabilities ?? {}, w.capability))).toEqual([]);
});
