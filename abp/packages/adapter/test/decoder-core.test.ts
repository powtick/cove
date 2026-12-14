import { describe, expect, test } from "bun:test";
import type { Interaction, RawRecord } from "@agent-bridge/protocol";

import { DecoderCore } from "../src/index.js";

const record: RawRecord = { seq: 7, channel: "hook", data: { text: "{}" } };
const interaction = (id: string, turn: string, state: Interaction["state"] = "pending"): Interaction =>
  ({
    id,
    turn,
    kind: "permission",
    state,
    occurrence: "",
    rev: 1,
    title: "Permission",
    prompt: "May I?",
    options: [],
    answerable: [],
    created_at: "2026-01-01T00:00:00.000Z",
    source: { decoder: "d", decoder_version: "1", channel: "hook", records: [7] },
  }) as unknown as Interaction;

describe("DecoderCore", () => {
  test("an item goes out when it is new or changed, not again when unchanged", () => {
    const core = new DecoderCore("d", "1");
    const item = core.newItem("a", "t1", { kind: "agent" }, { type: "agent_message", text: "hi" }, "hi", record, "2026-01-01T00:00:00.000Z");
    expect(item.source).toEqual({ decoder: "d", decoder_version: "1", channel: "hook", records: [7] });
    core.put(item);
    core.put(item);
    core.put({ ...item, fallback: "hi!" });
    expect(core.out.events.map((e) => e.type)).toEqual(["item_added", "item_updated"]);
  });

  test("what follows a rewind in a call goes out with the next one, which is asked for at once", () => {
    const core = new DecoderCore("d", "1");
    core.emit({ type: "session_updated", patch: { title: "before" } });
    core.deferRest();
    core.emit({ type: "session_updated", patch: { title: "after" } });
    const first = core.finish(1000, [5000]);
    expect([first.events.length, first.wake_at]).toEqual([1, 1000]);
    core.begin();
    const second = core.finish(1000, [5000]);
    expect([second.events.length, second.wake_at]).toEqual([1, 5000]);
    core.begin();
    expect(core.finish(1000).wake_at).toBeUndefined();
  });

  test("open interactions in the order they opened; a rewind forgets those of its turns", () => {
    const core = new DecoderCore("d", "1");
    expect(core.openInteraction(interaction("p1", "t1"), 1)).toBe(true);
    expect(core.openInteraction(interaction("p1", "t1"), 1)).toBe(false);
    core.openInteraction(interaction("p2", "t2"), 2);
    expect(core.updateInteraction(interaction("p1", "t1", "resolved"))).toBe(true);
    expect(core.updateInteraction(interaction("p1", "t1", "resolved"))).toBe(false);
    expect(core.openInteractions().map((i) => i.id)).toEqual(["p2"]);
    core.dropTurns(new Set(["t2"]));
    expect([core.hasInteraction("p2"), core.items.has("i-p2"), core.openInteractions().length]).toEqual([false, false, 0]);
  });

  test("a client's answer in flight: what the agent or the terminal says meanwhile waits; answered settles as the client did", () => {
    const core = new DecoderCore("d", "1");
    const answer = (seq: number, data: object): RawRecord => ({ seq, channel: "input", label: "respond", data: { text: JSON.stringify({ kind: "respond", ...data }) } });
    core.openInteraction(interaction("p1", "t1"), 1);
    core.screenDialogs.set("permission", { interaction: "p1", selected: "yes" });
    expect(core.clientAnswer(answer(2, { interaction: "p1", action: "keys:1" }))).toBeUndefined();
    expect(core.answering("p1")).toBe(true);
    // The dialog leaving the screen while the keys are typed is not the terminal's answer.
    expect(core.screenDialogsGone()).toEqual([]);
    let said = 0;
    core.resolve(interaction("p1", "t1"), { outcome: "denied", by: { route: "terminal" }, at: "2026-01-01T00:00:01.000Z" }, undefined, () => said++);
    expect([said, core.interaction("p1")?.state]).toEqual([0, "pending"]);
    const settled = core.clientAnswer(answer(3, { interaction: "p1", action: "answered", resolution: { outcome: "allowed", option: "yes", by: { route: "client" }, at: "2026-01-01T00:00:02.000Z" } }));
    expect(settled).toMatchObject({ action: "answered", interaction: { id: "p1", state: "pending" }, resolution: { outcome: "allowed" }, changed: true });
    expect([said, core.answering("p1"), core.interaction("p1")?.resolution?.by.route, core.screenDialogs.size]).toEqual([0, false, "client", 0]);
    // An input's own records (with an input id) are not answers.
    expect(core.clientAnswer({ seq: 4, channel: "input", label: "prompt", data: { text: JSON.stringify({ kind: "prompt", input_id: "i1", interaction: "p1" }) } })).toBeUndefined();
  });

  test("a client's answer that failed lets through what was said meanwhile, and gives back its screen dialogs once none is shown", () => {
    const core = new DecoderCore("d", "1");
    const answer = (seq: number, data: object): RawRecord => ({ seq, channel: "input", label: "respond", data: { text: JSON.stringify({ kind: "respond", ...data }) } });
    core.openInteraction(interaction("p1", "t1"), 1);
    core.screenDialogs.set("trust", { interaction: "p1", selected: "yes" });
    core.screenDialogs.set("other", { interaction: "p2" });
    core.clientAnswer(answer(2, { interaction: "p1", action: "keys:1" }));
    let later = 0;
    expect(core.holdWhileAnswering("p1", () => later++)).toBe(true);
    expect(core.holdWhileAnswering("p2", () => later++)).toBe(false);
    core.dialogShown = false;
    const failed = core.clientAnswer(answer(3, { interaction: "p1", action: "failed", reason: "dialog_gone" }));
    expect([later, failed]).toEqual([1, { action: "failed", interaction: "p1", gone: [{ interaction: "p1", selected: "yes" }] }]);
    expect([...core.screenDialogs.keys()]).toEqual(["other"]);
    // With a dialog still on screen, it stays for the screen to settle.
    core.screenDialogs.set("trust", { interaction: "p1" });
    core.clientAnswer(answer(4, { interaction: "p1", action: "keys:1" }));
    core.dialogShown = true;
    expect(core.clientAnswer(answer(5, { interaction: "p1", action: "failed" }))).toEqual({ action: "failed", interaction: "p1", gone: [] });
    // Settled with the answer's `ext` when nothing is typed.
    core.resolve(interaction("p1", "t1"), { outcome: "denied", by: { route: "terminal" }, at: "2026-01-01T00:00:03.000Z" }, { _atrium: 1 });
    expect(core.interaction("p1")?.resolution).toMatchObject({ outcome: "denied", ext: { _atrium: 1 } });
  });

  test("each activity change carries the same background work", () => {
    const core = new DecoderCore("d", "1");
    core.work.start("b1", { kind: "shell", label: "sleep 9" });
    core.working("hook", "t1");
    core.working("hook", "t1");
    core.waiting("permission", "hook", "t1");
    core.idle("osc");
    const background = { count: 1, tasks: [{ id: "b1", kind: "shell", label: "sleep 9", status: "running" }] };
    expect(core.out.events).toMatchObject([
      { type: "session_updated", patch: { state: { activity: "working", turn: "t1", background } } },
      { type: "session_updated", patch: { state: { activity: "waiting", waiting_on: "permission", turn: "t1", background } } },
      { type: "session_updated", patch: { state: { activity: "idle", background } } },
    ]);
    expect(core.state).toEqual({ activity: "idle", evidence: "osc", background });
  });
});
