import { expect, test } from "bun:test";
import { makeCard } from "../../../src/hub/modules/plugins/cards.js";
import { PluginManifestSchema } from "../../../src/ops/index.js";

const tool = { name: "book", title: "Book", description: "Book", confirm: true, choices: ["slot"], input_schema: { type: "object", properties: { slot: { type: "string", title: "Time" } } } };
const option = { id: "x", label: "X" };
const choice = { kind: "choice", id: "slot", label: "Pick", options: [option] };
const render = (block: unknown) => makeCard(tool, {}, { title: "A\nB", verb: "Do", blocks: [block] });
test("bounded blocks reject unknown kinds, excessive fields, oversized mail and invalid choice ids with a path", () => {
  const long = "a".repeat(140000);
  expect(() => makeCard(tool, {}, undefined, { plugin: "Book", account: "a".repeat(512 * 1024) })).toThrow("card");
  for (const block of [
    { kind: "fields", items: [{ label: "a", value: long }] },
    { kind: "source", label: "a", text: long },
    { kind: "text", text: long },
    { kind: "list", items: [{ text: long }] },
    { ...choice, options: [{ ...option, label: long }] },
    { kind: "html" },
    { ...choice, options: [option, option] },
    { ...choice, id: "other" },
    { ...choice, multi: true },
  ])
    expect(() => render(block)).toThrow("blocks.0");
  expect(() => makeCard(tool, {}, { title: "x", verb: "Do", blocks: Array(8).fill({ kind: "text", text: "a".repeat(100000) }) })).toThrow("card");
  expect(render({ kind: "text", text: "x".repeat(50000) }).blocks).toHaveLength(1);
});
test("external controls are visible, headings stay single-line and emoji survive", () => {
  const c = render({ kind: "source", label: "From", text: "a\u202e\u200b\u2069\u200e\u0001\n👩‍💻" });
  expect(c.title).toBe("A B");
  expect(c.blocks[0]).toMatchObject({ text: "a‹U+202E›‹U+200B›‹U+2069›‹U+200E›‹U+0001›\n👩‍💻" });
});
test("no preview keeps every argument and the manifest restricts choice types", () => {
  const c = makeCard(tool, { slot: "now", a: 2, note: "one\ntwo", object: { k: true }, arr: [1, 2] });
  expect(c.blocks).toEqual([
    {
      kind: "fields",
      items: [
        { label: "Time", value: "now" },
        { label: "a", value: "2" },
      ],
    },
    { kind: "text", label: "note", text: "one\ntwo" },
    { kind: "text", label: "object", text: JSON.stringify({ k: true }, null, 2) },
    { kind: "text", label: "arr", text: JSON.stringify([1, 2], null, 2) },
  ]);
  const valid = (t: unknown) => PluginManifestSchema.safeParse({ schema: 1, id: "book", name: "B", description: "B", server: ["x"], version: "1.0.0", tools: [t] }).success;
  expect(valid(tool)).toBe(true);
  expect(valid({ ...tool, choices: ["missing"] })).toBe(false);
  expect(valid({ ...tool, input_schema: { properties: { slot: { type: "number" } } } })).toBe(false);
  expect(valid({ ...tool, input_schema: { properties: { slot: { type: "array", items: { type: "number" } } } } })).toBe(false);
});

test("tabs indent message bodies but keep single-line fields readable", () => {
  const text = "Code:\n\tif (x)\n\t\tgo()";
  for (const kind of ["text", "source"]) expect(render({ kind, label: "A\tB", text }).blocks[0]).toMatchObject({ label: "A B", text });
  expect(render({ kind: "fields", items: [{ label: "To", value: "A\tB" }] }).blocks[0]).toMatchObject({ items: [{ label: "To", value: "A B" }] });
});

test("email preheader padding fits on a card without hiding individual bidi controls", () => {
  const padding = Array(6000).fill("\u200c \u00ad\u034f").join("\u00a0");
  expect(render({ kind: "source", label: "Mail", text: "Hi " + padding + "\nBody" }).blocks[0]).toMatchObject({ text: "Hi ‹U+200C ×18000›\nBody" });
  expect(render({ kind: "text", text: "a\u200b\u200c\u202e\u2067\u034f \u00ad \t👩‍💻\u200b" }).blocks[0]).toMatchObject({
    text: "a‹U+200B ×2›‹U+202E›‹U+2067›‹U+034F ×2› \t👩‍💻‹U+200B›",
  });
});

test("only cards synthesized without a preview omit the localized action", () => {
  expect(makeCard(tool, { slot: "x" })).not.toHaveProperty("verb");
  const preview = { title: "Review", blocks: [choice] };
  expect(() => makeCard(tool, {}, preview)).toThrow("verb");
  expect(makeCard(tool, {}, { ...preview, verb: "Reserve" }).verb).toBe("Reserve");
});
