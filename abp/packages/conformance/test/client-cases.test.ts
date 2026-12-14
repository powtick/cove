import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import { runClientCase } from "../src/index.js";
import { ROOT } from "./node-fs.js";

const dir = `${ROOT}/spec/client-cases`;
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort();

describe("client cases", () => {
  test("exist", () => expect(files.length).toBeGreaterThan(0));
  for (const file of files) {
    test(file, () => {
      expect(runClientCase(JSON.parse(readFileSync(`${dir}/${file}`, "utf8")))).toEqual([]);
    });
  }
});

test("the invariants are checked across the steps of a case: an interaction that was over and is pending again fails", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const steps = JSON.parse(readFileSync(`${dir}/updates-keep-the-newer-rev.json`, "utf8")).steps.slice(0, 2) as object[];
  const interaction = (rev: number, state: string) => ({
    id: "p1",
    occurrence: "p1#1",
    rev,
    turn: "t1",
    kind: "permission",
    title: "Allow?",
    prompt: "Allow?",
    state,
    answerable: ["client"],
    created_at: at,
    source: { decoder: "example", decoder_version: "1", channel: "hook" },
  });
  const event = (seq: number, body: object) => ({ kind: 1, channel: 0, json: { jsonrpc: "2.0", method: "session/event", params: { session: "s1", epoch: 1, seq, event: body } } });
  const receive = (...frames: object[]) => ({ do: "receive", frames, expect: [] });
  const mismatches = runClientCase({
    description: "an interaction comes back",
    steps: [
      ...steps,
      receive(
        event(1, { type: "turn_started", turn: { id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: at } }),
        event(2, { type: "interaction_opened", interaction: interaction(1, "pending") }),
      ),
      receive(event(3, { type: "interaction_updated", interaction: interaction(2, "resolved") })),
      receive(event(4, { type: "interaction_updated", interaction: interaction(3, "pending") })),
    ],
  });
  expect(mismatches.filter((m) => m.what.includes("invariant")).map((m) => m.what)).toEqual(["step 4: invariant 2"]);
});
