import { describe, expect, test } from "bun:test";
import { insertMention, isCurrentMention, mentionAt } from "../../design/fixtures/mentions.js";

describe("@ in the input box", () => {
  test("the word at the caret, when it starts with @", () => {
    expect(mentionAt("@", 1, "/repo")).toMatchObject({ from: 0, query: "" });
    expect(mentionAt("look at @src/re", 15, "/repo")).toMatchObject({ from: 8, query: "src/re" });
    expect(mentionAt("mail me@example.com", 19, "/repo")).toBeNull();
    expect(mentionAt("@src now", 8, "/repo")).toBeNull();
  });

  test("a list belongs to the same word, draft and session directory", () => {
    const field = { value: "a @sr b @sr", selectionStart: 5, selectionEnd: 5 };
    const request = mentionAt(field.value, field.selectionStart, "/repo");
    if (!request) throw new Error("missing request");
    expect(isCurrentMention(request, field, "/repo")).toBeTrue();
    expect(isCurrentMention(request, { ...field, selectionStart: 11, selectionEnd: 11 }, "/repo")).toBeFalse();
    expect(isCurrentMention(request, { ...field, selectionEnd: 6 }, "/repo")).toBeFalse();
    expect(isCurrentMention(request, { ...field, value: "a @sr changed" }, "/repo")).toBeFalse();
    expect(isCurrentMention(request, field, "/other")).toBeFalse();
    expect(isCurrentMention(request, field, undefined)).toBeFalse();
  });

  test("a file is put in with a space after it; a folder with a slash, to go on inside it", () => {
    const file = mentionAt("see @ret", 8, "/repo");
    const folder = mentionAt("@sr and more", 3, "/repo");
    if (!file || !folder) throw new Error("missing request");
    expect(insertMention(file, { rel: "src/retry.ts", kind: "file" })).toEqual({ text: "see @src/retry.ts ", caret: 18 });
    expect(insertMention(folder, { rel: "src", kind: "dir" })).toEqual({ text: "@src/ and more", caret: 5 });
    expect(insertMention(folder, { rel: "src", kind: "dir" }, "windows")).toEqual({ text: "@src\\ and more", caret: 5 });
    expect(insertMention(file, { rel: "src\\retry.ts", kind: "file" }, "windows")).toEqual({ text: "see @src\\retry.ts ", caret: 18 });
  });
});
