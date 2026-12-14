import type { BackgroundState, Item } from "@agent-bridge/protocol";
import { now } from "./fixtures.js";

export const work: BackgroundState = {
  count: 2,
  tasks: [
    { id: "watch", kind: "monitor", events: 3 },
    { id: "one", kind: "shell", command: "first", tool_call: "call" },
  ],
  ended: [
    { id: "two", kind: "shell", command: "second", status: "completed", tool_call: "call" },
    { id: "summary-only", kind: "monitor", status: "completed", last_event_text: "last update" },
  ],
};

const item = {
  turn: "fixture-turn-1",
  rev: 1,
  actor: { kind: "system" },
  created_at: now,
  final: true,
  source: { decoder: "fixture", decoder_version: "1", channel: "transcript" },
};
export const workItems: Item[] = [
  {
    ...item,
    id: "call",
    pos: 3,
    fallback: "two commands",
    body: {
      type: "tool_call",
      kind: "execute",
      call_id: "call",
      name: "run",
      status: "running",
      title: "two commands",
      content: [
        { type: "command", command: "first", output: { text: "a\n\x1b[32mb\x1b[0m\n", bytes: 13 } },
        { type: "command", command: "second", output: { text: "other", bytes: 5 } },
      ],
      output: { text: "combined", bytes: 8 },
    },
  },
  ...[1, 2, 3].map((seq) => ({ ...item, id: "watch-" + seq, pos: seq + 3, fallback: "event", body: { type: "background_event", kind: "monitor", task: "watch", text: "event " + seq, seq } })),
  { ...item, id: "expiry", pos: 7, fallback: "expired", body: { type: "background_event", kind: "monitor", task: "watch", text: "expired" } },
];
