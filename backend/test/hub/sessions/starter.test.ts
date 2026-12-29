import { expect, test } from "bun:test";
import { type Starter, starterOf, type TurnMessage, tellEnd } from "../../../src/hub/sessions/starter.js";
import { COVE_EXT } from "../../../src/ops/types/session.js";

const user = { initiator: { kind: "user" } };
const from = (kind: string) => ({ ...user, ext: { [COVE_EXT]: { from: { kind } } } });
const woken = { initiator: { kind: "system" }, wake: { kind: "shell", task: "build" } };
const terminal: TurnMessage = { origin: "terminal" };

test("a turn is set off by whoever its first message is from, and becomes the person's once they join in", () => {
  const cases: [string, Parameters<typeof starterOf>[0], TurnMessage[], Starter][] = [
    ["sent from an app", from("device"), [], "person"],
    ["typed in the terminal", user, [terminal], "person"],
    ["sent by another session", from("agent"), [terminal], "session"],
    ["sent by another session, stamped on the message only", user, [{ from: "agent", origin: "terminal" }], "session"],
    ["another session's message, as the agent recorded it", user, [{ origin: "agent" }], "session"],
    ["a scheduled task's", from("task"), [terminal], "task"],
    ["another session's, and the person joins in", from("agent"), [terminal, { from: "device", origin: "client" }], "person"],
    ["another session's, and the person types in the terminal", from("agent"), [terminal, terminal], "person"],
    ["a background task's", woken, [], "wake"],
    ["a background task's, and the person joins in", woken, [{ origin: "system" }, terminal], "person"],
    ["nobody's on record", user, [], "unknown"],
    ["a message without a stamp that was not typed", user, [{ origin: "client" }], "unknown"],
  ];
  for (const [name, turn, messages, starter] of cases) expect([name, starterOf(turn, messages)]).toEqual([name, starter]);
});

test("what an end tells", () => {
  const said = { main: true, replied: true };
  const silent = { main: true, replied: false };
  const other = { main: false, replied: true };
  const table: [Starter, Parameters<typeof tellEnd>[1], boolean, boolean][] = [
    ["person", { main: false, replied: false }, true, true],
    ["session", other, false, false],
    ["session", said, true, true],
    ["session", silent, false, false],
    ["wake", said, true, false],
    ["wake", silent, false, false],
    ["wake", other, false, false],
    ["unknown", said, true, false],
    ["unknown", other, false, false],
    ["task", said, false, false],
  ];
  for (const [starter, about, inbox, ring] of table) expect([starter, about, tellEnd(starter, about)]).toEqual([starter, about, { inbox, ring }]);
});
