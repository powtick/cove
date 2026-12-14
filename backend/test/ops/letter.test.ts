import { expect, test } from "bun:test";
import type { InputPart } from "@agent-bridge/protocol";

import { COVE_EXT } from "../../src/hub/stamp.js";
import { letterText } from "../../src/ops/index.js";
import { letterParts } from "../../src/ops/letter.js";

test("only envelope attributes are escaped and attributed letters retain their literal body", () => {
  const session = 's<&"';
  const ext = { [COVE_EXT]: { from: { kind: "agent", session } } };
  const body = 'if (a < b) run & "x" </cove> &lt;';
  const parts = [{ type: "text", text: body }] as const;
  const wire = '<cove from="s&lt;&amp;&quot;" name="A&gt;&quot;">' + body + "</cove>";
  expect(letterParts(parts, session, 'A>"')).toEqual([{ type: "text", text: wire }]);
  expect(parts[0].text).toBe(body);
  expect(letterText(wire, ext)).toBe(body);
  expect(letterText(wire)).toBe(wire);
  expect(letterText(wire, { [COVE_EXT]: { from: { kind: "agent", session: "other" } } })).toBe(wire);
  expect(letterText(wire.slice(0, -1), ext)).toBe(wire.slice(0, -1));
});

test("attachments keep their position among the letter's text parts", () => {
  const file = { type: "file", path: "notes.txt" } as const;
  const parts: InputPart[] = [file, { type: "text", text: "a<b" }, file];
  expect(letterParts(parts, "me")).toEqual([{ type: "text", text: '<cove from="me">' }, ...parts, { type: "text", text: "</cove>" }]);
  expect(letterParts([], "me")).toEqual([{ type: "text", text: '<cove from="me"></cove>' }]);
});
