import { describe, expect, test } from "bun:test";
import { keys, screenFromText } from "@agent-bridge/term";

import {
  answerDialogByOption,
  answerViaHook,
  awaitDelivery,
  clearInput,
  conditionMet,
  currentBranch,
  cycleUntil,
  Deadline,
  type Dialog,
  dialogOnScreen,
  eventMatches,
  flat,
  forwardCommand,
  InputLedger,
  inputReady,
  interruptSafely,
  noDialog,
  type Observation,
  optionId,
  pasteAndSubmit,
  queueTextMatches,
  recalledDraft,
  rpcRequest,
  sendKeys,
  sentAsMessage,
  sequence,
  stepRewound,
  strategy,
  submitCommand,
  TurnTracker,
  typeInput,
  until,
} from "../src/index.js";

const base: Observation = { now_ms: 0, timed_out: false, cancelled: false };

const dialog = (id: string): Dialog => ({
  id,
  rule: "permission@1",
  kind: "permission",
  prompt: "Allow?",
  options: [
    { id: "yes", label: "Yes", keys: ["1"], kind: "allow_once" },
    { id: "always", label: "Yes, always", keys: ["2"], kind: "allow_always", persists: true },
    { id: "no", label: "No", keys: ["escape"], kind: "deny" },
  ],
});
const withDialog = (id: string): Observation => ({ ...base, screen: screenFromText(20, 2, "Allow?"), screen_state: { dialog: dialog(id), input: { ready: false } } });

test("conditions", () => {
  const obs = withDialog("d1");
  expect(conditionMet({ type: "dialogShown" }, obs)).toBe(true);
  expect(conditionMet({ type: "dialogGone", dialog: "d0" }, obs)).toBe(true);
  expect(conditionMet({ type: "screenContains", text: "Allow" }, obs)).toBe(true);
  expect(conditionMet({ type: "inputReady", empty: true }, { ...base, screen_state: { input: { ready: true, empty: false } } })).toBe(false);
  expect(conditionMet({ type: "localIdle" }, { ...base, local_active: true })).toBe(false);
  expect(conditionMet({ type: "screenChanged" }, { ...base, screen_changed: true })).toBe(true);
  const event = { type: "item_added", item: { body: { type: "user_message", input_id: "i1" } } };
  expect(eventMatches(event as never, { type: "item_added", where: { "item.body.input_id": "i1" } })).toBe(true);
  expect(conditionMet({ type: "event", match: { type: "item_added", where: { "item.body.input_id": "i2" } } }, { ...base, events: [event as never] })).toBe(false);
});

describe("strategies", () => {
  test("pasteAndSubmit refuses a dialog or a draft, waits for the input box, and can pause before submitting", () => {
    expect(pasteAndSubmit("hi").step(withDialog("d")).type).toBe("abort");
    expect(pasteAndSubmit("hi").step({ ...base, screen_state: { input: { ready: true, empty: false, text: "x" } } })).toEqual({
      type: "abort",
      abort: { reason: "input_draft", message: "the input box holds unsent text" },
    });
    const s = pasteAndSubmit("hi", { readyTimeoutMs: 100, submitDelayMs: 50 });
    expect(s.step(base).type).toBe("wait");
    expect(s.step({ ...base, screen_state: { input: { ready: true, empty: true } } })).toEqual({
      type: "do",
      actions: [
        { type: "paste", text: "hi", bracketed: true },
        { type: "delay", ms: 50 },
        { type: "keys", keys: keys("enter") },
      ],
    });
  });

  test("typeInput: the text and Enter at once; with a staged image, its path apart, and Enter only once the screen shows it attached", () => {
    const ready = { ...base, screen_state: { input: { ready: true, empty: true } } };
    expect(typeInput({ input_id: "i", parts: [{ type: "text", text: "hi" }], text: "hi" }).step(ready)).toEqual({
      type: "do",
      actions: [
        { type: "paste", text: "hi", bracketed: true },
        { type: "keys", keys: keys("enter") },
      ],
    });
    const image = {
      input_id: "i",
      parts: [
        { type: "text" as const, text: "see" },
        { type: "image" as const, ref: "a", mime: "image/png" },
      ],
      attachments: { a: "/path/to/repo/a.png" },
      text: "see /path/to/repo/a.png",
    };
    const s = typeInput(image);
    expect(s.step(ready)).toEqual({
      type: "do",
      actions: [
        { type: "paste", text: "see", bracketed: true },
        { type: "type", text: " " },
        { type: "paste", text: "/path/to/repo/a.png", bracketed: true },
      ],
    });
    expect(s.step({ ...base, now_ms: 100, screen_state: { input: { ready: true, empty: false, text: "see" } } }).type).toBe("wait");
    expect(s.step({ ...base, now_ms: 200, screen_state: { input: { ready: true, empty: false, text: "see [Image #1]" } } })).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("enter") }] });
    // An agent's own count of attached images, its own submit keys, and what must hold first.
    let ready2 = false;
    const own = typeInput(image, {
      attachedImages: (obs) => ((obs.screen?.lines ?? []).some((l) => l.includes("1 attached")) ? 1 : 0),
      submit: ["alt+m"],
      before: strategy(() => (ready2 ? { type: "done" } : { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 10 })),
    });
    expect(own.step(ready).type).toBe("wait");
    ready2 = true;
    expect(own.step(ready).type).toBe("do");
    expect(own.step({ ...ready, now_ms: 300, screen: screenFromText(20, 1, "1 attached") })).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("alt+m") }] });
    expect(own.step({ ...ready, now_ms: 9000 })).toEqual({ type: "done" });
  });

  test("answerDialogByOption finds the option by id or kind, never presses a persisting one without consent", () => {
    expect(answerDialogByOption({ kind: "deny" }).step(withDialog("d"))).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("escape") }] });
    expect(answerDialogByOption({ option: "always" }).step(withDialog("d"))).toEqual({ type: "abort", abort: { reason: "persist_not_confirmed" } });
    expect(answerDialogByOption({ option: "always", allowPersist: true }).step(withDialog("d")).type).toBe("do");
    expect(answerDialogByOption({ dialog: "old", option: "yes" }).step(withDialog("new"))).toEqual({ type: "abort", abort: { reason: "dialog_gone" } });
  });

  test("answerViaHook replies to the held hook, else falls back to keys", () => {
    const held = { id: "h1", identity: { event: "Ask" }, payload: {}, interaction: "p1" };
    expect(answerViaHook("p1", { kind: "allow" }, sendKeys(["y"])).step({ ...base, held_hooks: [held] })).toEqual({
      type: "do",
      actions: [{ type: "hook_reply", hook: "h1", decision: { kind: "allow" } }],
    });
    expect(answerViaHook("p2", { kind: "allow" }, sendKeys(["y"])).step({ ...base, held_hooks: [held] })).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("y") }] });
  });

  test("interruptSafely only presses keys while working; clearInput clears a draft", () => {
    expect(interruptSafely().step(base)).toEqual({ type: "abort", abort: { reason: "not_working", message: "the agent is not working" } });
    expect(interruptSafely().step({ ...base, status: { state: "working" } }).type).toBe("do");
    expect(clearInput().step({ ...base, screen_state: { input: { ready: true, empty: true } } })).toEqual({ type: "done" });
    expect(clearInput().step({ ...base, screen_state: { input: { ready: true, empty: false } } }).type).toBe("do");
  });

  test("pasteAndSubmit pastes separate pieces, and leaves the text unsubmitted without submit keys", () => {
    const pieces = [
      { type: "paste" as const, text: "look", bracketed: true },
      { type: "type" as const, text: " " },
      { type: "paste" as const, text: "/path/to/a.png", bracketed: true },
    ];
    expect(pasteAndSubmit("look /path/to/a.png", { pieces, submit: [] }).step(base)).toEqual({ type: "do", actions: pieces });
  });

  test("clearInput presses again while text is left, up to maxPresses", () => {
    const draft: Observation = { ...base, screen_state: { input: { ready: true, empty: false, text: "two\nlines" } } };
    const s = clearInput({ maxPresses: 2 });
    expect(s.step(draft).type).toBe("do");
    expect(s.step(draft)).toEqual({ type: "wait", condition: { type: "inputReady", empty: true }, timeout_ms: 700 });
    expect(s.step({ ...draft, timed_out: true }).type).toBe("do");
    expect(s.step({ ...draft, timed_out: true })).toEqual({ type: "abort", abort: { reason: "timed_out", message: "the input box did not empty" } });
  });

  test("cycleUntil presses one key at a time, each after the value moved, and stops at the target", () => {
    const mode = (m: string, now_ms = 0): Observation => ({ ...base, now_ms, screen_state: { input: { ready: true }, observed: { mode: m } } });
    const s = cycleUntil({ keys: ["shift+tab"], read: (o) => o.screen_state?.observed?.mode, target: "plan", maxPresses: 4 });
    expect(s.step(mode("default"))).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("shift+tab") }] });
    // Not moved yet: no second press.
    expect(s.step(mode("default", 10)).type).toBe("wait");
    expect(s.step(mode("acceptEdits", 20))).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("shift+tab") }] });
    expect(s.step(mode("plan", 30))).toEqual({ type: "done" });
    const never = cycleUntil({ keys: ["shift+tab"], read: () => "default", target: "plan", maxPresses: 2 });
    never.step(mode("default"));
    expect(never.step(mode("default", 5000))).toEqual({ type: "abort", abort: { reason: "timed_out", message: "plan did not show up" } });
    const scale = cycleUntil({ keys: (v) => [v === "high" ? "left" : "right"], read: (o) => o.screen_state?.observed?.effort, target: "low", maxPresses: 5 });
    expect(scale.step({ ...base, screen_state: { input: { ready: true }, observed: { effort: "high" } } })).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("left") }] });
  });

  test("until waits on the screen and gives up; noDialog, inputReady and dialogOnScreen guard the box and the dialog", () => {
    const wait = until((o) => o.screen_state?.input?.ready === true, 100, "the box", "dialog_gone");
    expect(wait.step(base)).toEqual({ type: "wait", condition: { type: "screenChanged" }, timeout_ms: 100 });
    expect(wait.step({ ...base, timed_out: true })).toEqual({ type: "abort", abort: { reason: "dialog_gone", message: "the box" } });
    expect(noDialog().step(withDialog("d"))).toEqual({ type: "abort", abort: { reason: "dialog_open", message: "a dialog is open" } });
    expect(noDialog().step(base)).toEqual({ type: "done" });
    expect(inputReady(50).step({ ...base, screen_state: { input: { ready: true } } })).toEqual({ type: "done" });
    expect(dialogOnScreen("permission").step(withDialog("d"))).toEqual({ type: "done" });
    expect(dialogOnScreen("question").step({ ...withDialog("d"), timed_out: true })).toEqual({ type: "abort", abort: { reason: "dialog_gone", message: "the dialog is not on screen" } });
    expect(flat("  a  b\n")).toBe("a b");
  });

  test("submitCommand pastes and submits; a command still in the box a moment later gets Enter again", () => {
    const s = submitCommand("/compact");
    expect(s.step({ ...base, screen_state: { input: { ready: true, empty: true } } }).type).toBe("do");
    const still = { ...base, now_ms: 1000, screen_state: { input: { ready: true, empty: false, text: "/compact" } } };
    expect(s.step(still)).toEqual({ type: "wait", condition: { type: "screenChanged" }, timeout_ms: 800 });
    // Two more Enters at most, then it gives up on the box.
    const presses = new Set<string>();
    for (let now = 2000; now <= 8000; now += 1000) {
      const step = s.step({ ...still, now_ms: now });
      if (step.type === "done") break;
      if (step.type === "do") presses.add(String(now));
    }
    expect(presses.size).toBe(2);
  });

  test("awaitDelivery waits for the user message; rpcRequest and sequence", () => {
    const wait = awaitDelivery("i1", 1000);
    expect(wait.step(base).type).toBe("wait");
    expect(wait.step({ ...base, timed_out: true })).toEqual({ type: "done", value: { delivered: false } });
    const rpc = rpcRequest({ method: "ping" });
    expect(rpc.step(base)).toEqual({ type: "do", actions: [{ type: "rpc", method: "ping" }] });
    expect(rpc.step({ ...base, rpc: { ok: true, value: 1 } })).toEqual({ type: "done", value: 1 });
    const both = sequence(sendKeys(["a"]), sendKeys(["b"]));
    expect(both.step(base)).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("a") }] });
    expect(both.step(base)).toEqual({ type: "do", actions: [{ type: "keys", keys: keys("b") }] });
  });
});

describe("decoder helpers", () => {
  const input = (seq: number, data: object, label = "prompt") => ({ seq, channel: "input", label, data: { text: JSON.stringify({ kind: label, ...data }) } });

  test("the input ledger matches only the first user message after an input, and forgets after local typing", () => {
    const ledger = new InputLedger();
    ledger.note(input(1, { kind: "prompt", input_id: "i1", text: "hello  world", ext: { _a: 1 } }));
    expect(ledger.userMessage("hello world")).toEqual({ input_id: "i1", ext: { _a: 1 } });
    expect(ledger.userMessage("hello world")).toBeUndefined();
    ledger.note(input(2, { kind: "prompt", input_id: "i2", text: "x" }));
    ledger.note(input(3, { kind: "local_input" }, "local_input"));
    expect(ledger.userMessage("x")).toBeUndefined();
    ledger.note(input(4, { kind: "prompt", input_id: "i3", text: "y" }));
    expect(ledger.userMessage("not y")).toBeUndefined();
    expect(ledger.userMessage("y")).toBeUndefined();
  });

  test("a native correction undoes steering priority without duplicating the ledger entry", () => {
    const ledger = new InputLedger();
    for (const [i, id] of ["first", "second"].entries()) {
      ledger.note(input(2 * i + 1, { input_id: id, text: "同一条记录" }));
      ledger.note(input(2 * i + 2, { input_id: id, action: "native" }, "delivery"));
    }
    ledger.note(input(5, { input_id: "second", action: "steering" }, "delivery"));
    ledger.note(input(6, { input_id: "second", action: "native" }, "delivery"));
    ledger.note(input(7, {}, "local_input"));
    expect(ledger.userMessage("同一条记录")?.input_id).toBe("first");
    expect(ledger.userMessage("同一条记录")?.input_id).toBe("second");
    expect(ledger.userMessage("同一条记录")).toBeUndefined();
  });

  test("a non-head action cannot take a message ahead of a native prompt", () => {
    const ledger = new InputLedger();
    ledger.note(input(1, { input_id: "first", text: "queued" }));
    ledger.note(input(2, { input_id: "first", action: "native" }, "delivery"));
    ledger.note(input(3, { input_id: "action", text: "label" }, "action"));
    expect(ledger.userMessage("local")).toBeUndefined();
    expect(ledger.userMessage("queued")?.input_id).toBe("first");
    expect(ledger.userMessage("command")?.input_id).toBe("action");
  });

  test("equal inputs and an answer are consumed in write order, once per message", () => {
    const ledger = new InputLedger();
    const first = { input_id: "one", text: "same", ext: { _sender: 1 } };
    ledger.note(input(1, first));
    ledger.note(input(2, { interaction: "feedback", action: "answered", text: "same" }, "respond"));
    ledger.note(input(3, { input_id: "two", text: "same", ext: { _sender: 2 } }, "steer"));
    ledger.note(input(4, first));
    ledger.note(input(5, { input_id: "two", action: "keys:1" }, "steer"));
    expect(ledger.userMessage("same")).toEqual({ input_id: "one", ext: { _sender: 1 } });
    expect(ledger.clientMessage("same")).toEqual({ answer: "feedback" });
    expect(ledger.userMessage("same")).toEqual({ input_id: "two", ext: { _sender: 2 } });
    expect(ledger.clientMessage("same")).toEqual({});
  });

  test("native prompts survive unrelated input, long turns and a steer overtaking them", () => {
    const ledger = new InputLedger();
    for (const [i, id] of ["a", "b", "c"].entries()) {
      ledger.note(input(2 * i + 1, { input_id: id, text: id }));
      ledger.note(input(2 * i + 2, { input_id: id, action: id === "c" ? "steering" : "native" }, "delivery"));
    }
    ledger.note(input(7, {}, "local_input"));
    expect(ledger.userMessage("other")).toBeUndefined();
    expect(ledger.userMessage("c")?.input_id).toBe("c");
    expect(ledger.batch("a\nb")).toEqual(["a", "b"]);
    expect(ledger.userMessage("a")?.input_id).toBe("a");
    expect(ledger.userMessage("b")?.input_id).toBe("b");
    expect(ledger.userMessage("c")).toBeUndefined();
  });

  describe("a message that joins queued prompts", () => {
    const queued = (texts: Record<string, string>, action = "steering") => {
      const ledger = new InputLedger();
      let seq = 0;
      for (const [id, text] of Object.entries(texts)) {
        ledger.note(input(++seq, { input_id: id, text }));
        ledger.note(input(++seq, { input_id: id, action, ...(action === "steering" && { inferred: true }) }, "delivery"));
      }
      return ledger;
    };
    const ids = (ledger: InputLedger, text: string) => ledger.merged(text).map((part) => [part, ledger.userMessage(part)?.input_id]);

    test("has one part per prompt in the order it was joined, then the person's own text", () => {
      const texts = { a: "first\n\nline two", b: "second", c: "third" };
      expect(ids(queued(texts), "first\n\nline two\nsecond\nthird")).toEqual([
        ["first\n\nline two", "a"],
        ["second", "b"],
        ["third", "c"],
      ]);
      expect(ids(queued(texts), "third\nfirst\n\nline two\nand mine")).toEqual([
        ["third", "c"],
        ["first\n\nline two", "a"],
        ["and mine", undefined],
      ]);
    });

    test("prefers the longest prompt that fits", () => {
      expect(ids(queued({ short: "go", long: "go\nnow" }), "go\nnow\ngo")).toEqual([
        ["go\nnow", "long"],
        ["go", "short"],
      ]);
    });

    test("is left whole when it only begins like a prompt still in the queue", () => {
      const text = "yes\nbut later";
      expect(queued({ a: "yes" }, "native").merged(text)).toEqual([text]);
      expect(queued({ a: "yes", b: "no" }, "native").merged("yes\nno")).toEqual(["yes", "no"]);
      expect(queued({ a: "yes" }).merged("yes, but later")).toEqual(["yes, but later"]);
      expect(queued({ a: "yes" }).merged("yes\n")).toEqual(["yes\n"]);
      expect(new InputLedger().merged(text)).toEqual([text]);
      // The agent's record of it can come before the screen shows the queue gone.
      expect(queued({ a: "yes" }, "native").merged(text, true)).toEqual(["yes", "but later"]);
    });
  });

  test("a cancelled input matches while its text is back in the composer, until another message is sent", () => {
    const ledger = new InputLedger();
    for (const [i, id] of ["a", "b"].entries()) {
      ledger.note(input(3 * i + 1, { input_id: id, text: `text ${id}` }));
      ledger.note(input(3 * i + 2, { input_id: id, action: "native" }, "delivery"));
      ledger.note(input(3 * i + 3, { input_id: id, action: "cancelled", draft: true }, "delivery"));
    }
    ledger.note(input(7, {}, "local_input"));
    const parts = ledger.merged("text a\ntext b\nand mine");
    expect(parts.map((part) => ledger.userMessage(part)?.input_id)).toEqual(["a", "b", undefined]);
    ledger.note(input(8, { input_id: "c", text: "text c" }));
    ledger.note(input(9, { input_id: "c", action: "native" }, "delivery"));
    ledger.note(input(10, { input_id: "c", action: "cancelled", draft: true }, "delivery"));
    expect(ledger.userMessage("text c, edited")).toBeUndefined();
    expect(ledger.userMessage("text c")).toBeUndefined();
  });

  test("a write that local typing made uncertain counts again in its place once the queue shows it", () => {
    const ledger = new InputLedger();
    ledger.note(input(1, { input_id: "typed", text: "same" }));
    ledger.note(input(2, {}, "local_input"));
    ledger.note(input(3, { input_id: "next", text: "same" }));
    ledger.note(input(4, { input_id: "next", action: "native" }, "delivery"));
    ledger.note(input(5, { input_id: "typed", action: "native" }, "delivery"));
    ledger.note(input(6, {}, "local_input"));
    expect(ledger.userMessage("same")?.input_id).toBe("typed");
    expect(ledger.userMessage("same")?.input_id).toBe("next");
  });

  test("an inferred promotion the bridge gave up still matches, until the same text is sent again", () => {
    const give = (ledger: InputLedger) => {
      ledger.note({ ...input(1, { input_id: "old", text: "go on" }), observed_at: "2026-01-01T00:00:00Z" });
      ledger.note({ ...input(2, { input_id: "old", action: "steering", inferred: true }, "delivery"), observed_at: "2026-01-01T00:01:00Z" });
      ledger.note({ ...input(3, { input_id: "old", action: "unknown" }, "delivery"), observed_at: "2026-01-01T00:11:00Z" });
      ledger.note({ ...input(4, { input_id: "other", text: "else" }), observed_at: "2026-01-01T02:00:00Z" });
      return ledger;
    };
    expect(give(new InputLedger()).userMessage("go on")?.input_id).toBe("old");
    const again = give(new InputLedger());
    again.note({ ...input(5, { input_id: "new", text: "go on" }), observed_at: "2026-01-01T02:00:01Z" });
    expect(again.userMessage("go on")?.input_id).toBe("new");
    expect(again.userMessage("go on")).toBeUndefined();
  });

  test("a mismatch consumes just the head, a local keystroke clears every remaining candidate", () => {
    const ledger = new InputLedger();
    for (const [i, id] of ["a", "b", "c", "d"].entries()) ledger.note(input(i + 1, { input_id: id, text: id }));
    expect(ledger.userMessage("different")).toBeUndefined();
    expect(ledger.userMessage("b")).toEqual({ input_id: "b" });
    ledger.note(input(5, { kind: "local_input" }, "local_input"));
    expect(ledger.userMessage("c")).toBeUndefined();
    expect(ledger.userMessage("d")).toBeUndefined();
  });

  test("observations expire unconfirmed writes individually, including without another write", () => {
    const ledger = new InputLedger();
    ledger.note({ ...input(1, { input_id: "old", text: "same" }), observed_at: "2026-01-01T00:00:00Z" });
    ledger.note({ ...input(2, { input_id: "recent", text: "same" }), observed_at: "2026-01-01T00:00:40Z" });
    ledger.note({ seq: 3, channel: "transcript", observed_at: "2026-01-01T00:01:00Z", data: { text: "" } });
    expect(ledger.userMessage("same")).toEqual({ input_id: "recent" });
    ledger.note({ ...input(4, { input_id: "expired", text: "words" }), observed_at: "2026-01-01T00:02:00Z" });
    ledger.note({ seq: 5, channel: "hook", observed_at: "2026-01-01T00:05:00Z", data: { text: "" } });
    expect(ledger.userMessage("words")).toBeUndefined();
  });

  test("an uncertain write can match until ten minutes after the delivery record", () => {
    const ledger = new InputLedger();
    ledger.note({ ...input(1, { input_id: "slow", text: "go" }), observed_at: "2026-01-01T00:00:00Z" });
    ledger.note({ ...input(2, { input_id: "slow", action: "unknown" }, "delivery"), observed_at: "2026-01-01T00:00:15Z" });
    ledger.note({ seq: 3, channel: "transcript", observed_at: "2026-01-01T00:10:14.999Z", data: { text: "" } });
    expect(ledger.userMessage("go")).toEqual({ input_id: "slow" });
  });

  test("a repeated unknown delivery record does not extend the late match window", () => {
    const ledger = new InputLedger();
    const unknown = { input_id: "slow", action: "unknown" };
    ledger.note({ ...input(1, { input_id: "slow", text: "go" }), observed_at: "2026-01-01T00:00:00Z" });
    ledger.note({ ...input(2, unknown, "delivery"), observed_at: "2026-01-01T00:00:15Z" });
    ledger.note({ ...input(3, unknown, "delivery"), observed_at: "2026-01-01T00:05:00Z" });
    ledger.note({ seq: 4, channel: "transcript", observed_at: "2026-01-01T00:10:15Z", data: { text: "" } });
    expect(ledger.userMessage("go")).toBeUndefined();
  });

  test.each(["a new write", "local typing", "cancellation", "a mismatch"])("%s ends late matching even if uncertainty is reported again", (cause) => {
    const ledger = new InputLedger();
    ledger.note({ ...input(1, { input_id: "old", text: "go" }), observed_at: "2026-01-01T00:00:00Z" });
    ledger.note({ ...input(2, { input_id: "old", action: "unknown" }, "delivery"), observed_at: "2026-01-01T00:00:15Z" });
    ledger.note({ seq: 3, channel: "transcript", observed_at: "2026-01-01T00:04:00Z", data: { text: "" } });
    if (cause === "a new write") ledger.note(input(4, { input_id: "new", text: "go" }));
    if (cause === "local typing") ledger.note(input(4, {}, "local_input"));
    if (cause === "cancellation") ledger.note(input(4, { input_id: "old", action: "cancelled" }, "delivery"));
    if (cause === "a mismatch") expect(ledger.userMessage("different")).toBeUndefined();
    ledger.note({ ...input(5, { input_id: "old", action: "unknown" }, "delivery"), observed_at: "2026-01-01T00:04:01Z" });
    expect(ledger.userMessage("go")?.input_id).toBe(cause === "a new write" ? "new" : undefined);
  });

  test("queue evidence can precede an earlier user line and keeps each taken steer alive during a long tool call", () => {
    const ledger = new InputLedger();
    const observed_at = "2026-01-01T00:00:00Z";
    ledger.note({ ...input(1, { input_id: "first", text: "go" }), observed_at });
    ledger.note({ ...input(2, { input_id: "next", text: "again" }, "steer"), observed_at });
    ledger.note({ ...input(3, { input_id: "last", text: "again" }, "steer"), observed_at });
    expect(ledger.taken("unrelated")).toBeUndefined();
    expect(ledger.taken("again")).toEqual({ input_id: "next" });
    expect(ledger.taken("again")).toEqual({ input_id: "last" });
    expect(ledger.userMessage("go")).toEqual({ input_id: "first" });
    ledger.note({ seq: 4, channel: "transcript", observed_at: "2026-01-01T00:03:00Z", data: { text: "" } });
    expect(ledger.userMessage("again")).toEqual({ input_id: "next" });
    expect(ledger.userMessage("again")).toEqual({ input_id: "last" });
  });

  test("a lost queue acknowledgement restarts only the affected input's timer and only once", () => {
    const ledger = new InputLedger();
    for (const [i, id] of ["first", "second"].entries()) {
      ledger.note(input(i + 1, { input_id: id, text: id }, "steer"));
      ledger.taken(id);
    }
    expect(ledger.userMessage("different")).toBeUndefined();
    expect(ledger.withUnmatched({ events: [] }).unmatched).toEqual(["first"]);
    expect(ledger.withUnmatched({ events: [] }).unmatched).toBeUndefined();
    expect(ledger.userMessage("second")).toEqual({ input_id: "second" });
  });

  test("an action matches the first user message after it whatever its text, not one after local typing", () => {
    const ledger = new InputLedger();
    ledger.note(input(1, { kind: "action", input_id: "a1", text: "Set a goal" }, "action"));
    expect(ledger.userMessage("/goal the tests pass")).toEqual({ input_id: "a1" });
    expect(ledger.userMessage("/goal the tests pass")).toBeUndefined();
    ledger.note(input(2, { kind: "action", input_id: "a2", text: "Review the changes" }, "action"));
    ledger.note(input(3, { kind: "local_input" }, "local_input"));
    expect(ledger.userMessage("/review")).toBeUndefined();
  });

  test("text an answer sent as a message of its own makes the next user message with that text the client's, by the interaction", () => {
    const ledger = new InputLedger();
    // The answer's own steps type keys only; the `answered` record says what it sent as a message.
    ledger.note(input(1, { kind: "respond", interaction: "plan-1", action: "keys:1" }));
    ledger.note(input(2, { kind: "respond", interaction: "plan-1", action: "answered", resolution: { outcome: "denied" }, text: "Use  a table" }));
    // Not something the agent took as a queued input.
    expect(ledger.taken("Use a table")).toBeUndefined();
    expect(ledger.clientMessage("Use a table")).toEqual({ answer: "plan-1" });
    expect(ledger.clientMessage("Use a table")).toEqual({});
    // An answer without text opens nothing; local typing in between ends the chance; `userMessage` matches inputs only.
    ledger.note(input(3, { kind: "respond", interaction: "plan-2", action: "answered", resolution: { outcome: "allowed" } }));
    expect(ledger.clientMessage("Use a table")).toEqual({});
    ledger.note(input(4, { kind: "respond", interaction: "plan-3", action: "answered", resolution: { outcome: "denied" }, text: "x" }));
    ledger.note(input(5, { kind: "local_input" }, "local_input"));
    expect(ledger.clientMessage("x")).toEqual({});
    ledger.note(input(6, { kind: "respond", interaction: "plan-4", action: "answered", resolution: { outcome: "denied" }, text: "y" }));
    expect(ledger.userMessage("y")).toBeUndefined();
    expect(sentAsMessage("y").step(base)).toEqual({ type: "done", sent: { text: "y" } });
  });

  test("turns, deadlines and rollback points", () => {
    const turns = new TurnTracker();
    expect(turns.start("T").map((e) => e.type)).toEqual(["turn_started"]);
    expect(turns.start("T").map((e) => e.type)).toEqual(["turn_updated", "turn_started"]);
    expect(turns.end("T", "completed")[0]).toMatchObject({ type: "turn_updated", turn: { id: "t2", status: "completed" } });
    const deadline = new Deadline();
    expect(deadline.arm(1000, 1500)).toBe(2500);
    expect(deadline.due(2000)).toBeUndefined();
    expect(deadline.due(3000)).toBe(2500);
    expect(
      currentBranch(
        new Map([
          ["c", "b"],
          ["b", "a"],
          ["a", undefined],
        ]),
        "c",
      ),
    ).toEqual(["a", "b", "c"]);
    expect(stepRewound(5, 3)).toBe(true);
    expect(stepRewound(undefined, 3)).toBe(false);
  });

  test("option ids come from the text, not the number", () => {
    expect(optionId("1. Yes, allow once")).toBe(optionId("❯ 2. yes,  allow ONCE"));
  });
});

describe("forwarding commands", () => {
  test("byte-stable, no endpoint in the text, always exit 0; observe-only prints nothing", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, expanded when the hook command runs
    const endpointFile = "${HOME}/.acme/abp-endpoint";
    const observe = forwardCommand({ agent: "acme", endpointFile, timeoutS: 5, decides: false });
    expect(observe).toBe(forwardCommand({ agent: "acme", endpointFile, timeoutS: 5, decides: false }));
    expect(observe).toContain("exit 0");
    expect(observe).toContain(">/dev/null 2>&1");
    expect(observe).toContain("-m 4 ");
    expect(observe).not.toMatch(/http:|token=/);
    expect(forwardCommand({ agent: "acme", endpointFile: "/x", timeoutS: 5, decides: true })).toContain('"$u" 2>/dev/null');
    expect(() => forwardCommand({ agent: "acme", endpointFile: "/x'y", timeoutS: 5, decides: false })).toThrow(TypeError);
  });
});

test("a clipped queue preview is insufficient to clear or submit a different draft", () => {
  for (const submit of [false, true]) {
    const edit = recalledDraft(["a much longer original message"], { submit });
    expect(edit.step({ ...base, screen_state: { input: { ready: true, empty: false, text: "a much…" } } })).toMatchObject({ type: "abort", abort: { reason: "input_not_editable" } });
  }
});

test("the visible part of a long draft is recognized with its pictures", () => {
  const long = Array.from({ length: 40 }, (_, i) => `${i + 1}. 第 ${i + 1} 条，照 /srv/plans/very-long-plan-name.md 做。`).join("\n");
  const text = `<letter>\n${long}\n见图 /node/staged/a.png 和 /node/staged/b.png </letter>`;
  const clipped = (visible: string) => ({ ready: true, empty: false, clipped: true as const, text: visible });
  const step = (input: ReturnType<typeof clipped>) => recalledDraft([text], {}).step({ ...base, screen: screenFromText(80, 1, ""), screen_state: { input } }).type;
  // The terminal wraps a path anywhere and shows a picture as its number.
  const tail = "40. 第 40 条，照 /srv/plans/very-lo  \nng-plan-name.md 做。\n见图 [Image #1] 和 [Image #2]  </letter>";
  expect(step(clipped(tail))).toBe("do");
  expect(step(clipped("[Image #2]  </letter>"))).toBe("do");
  expect(step(clipped(tail.replace("第 40 条", "第 41 条")))).toBe("abort");
  // A picture stands only where the text has a path.
  expect(step(clipped("40. 第 [Image #1] 条"))).toBe("abort");
  expect(step(clipped("见图 [Image #1] </letter>"))).toBe("abort");
  // Clearing goes on once the last picture is gone.
  const edit = recalledDraft([text], {});
  const at = (input: ReturnType<typeof clipped>) => edit.step({ ...base, screen: screenFromText(80, 1, ""), screen_state: { input }, screen_changed: true }).type;
  for (const visible of [tail, "40. 第 40 条，照 /srv/plans/very-lo  \nng-plan-name.md 做。\n见图 [Image #1] 和", "39. 第 39 条，照"]) expect(at(clipped(visible))).toBe("do");
  // A cut-off preview that already shows a picture is that message too.
  expect(queueTextMatches("见图 [Image #1] 后面还有很…", "见图 /node/staged/a.png 后面还有很多字")).toBe(true);
  expect(queueTextMatches("见图 [Image #1] 后面没有…", "见图 /node/staged/a.png 后面还有很多字")).toBe(false);
});

test("the recall limit counts double-width cells at the observed terminal width", () => {
  for (const [cols, rows] of [
    [100, 3],
    [50, 5],
    [202, 1],
  ] as const) {
    const text = "文".repeat(101);
    const edit = recalledDraft([text], {});
    const screen = screenFromText(cols, 1, "文");
    const input = { ready: true, empty: false, clipped: true as const, text: "文" };
    const repaint = { ...base, screen, screen_state: { input }, screen_changed: true };
    for (let i = 0; i < 2 * rows; i++) expect(edit.step(repaint).type).toBe("do");
    expect(edit.step(repaint).type).toBe("wait");
  }
});
