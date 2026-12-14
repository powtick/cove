import { describe, expect, test } from "bun:test";
import { answerOf, canSubmit, type FormField, fieldError, initialValues, maskSecrets } from "../../design/fixtures/form.js";
import { fill } from "../../design/strings/format.js";

describe("fill", () => {
  test("drops the space between a Chinese value and Chinese text", () => {
    expect(fill("无法连接 {domain} 的 hub", { domain: "工坊" })).toBe("无法连接工坊的 hub");
    expect(fill("{name} 的 hub", { name: "实验室" })).toBe("实验室的 hub");
  });
  test("keeps it around Latin values and digits", () => {
    expect(fill("无法连接 {domain} 的 hub", { domain: "studio" })).toBe("无法连接 studio 的 hub");
    expect(fill("修改了 {n} 个文件", { n: 3 })).toBe("修改了 3 个文件");
    expect(fill("{repo} · 新 worktree", { repo: "工坊" })).toBe("工坊 · 新 worktree");
  });
  test("leaves unknown slots alone", () => {
    expect(fill("a {x} b", {})).toBe("a {x} b");
  });
});

const FIELDS: FormField[] = [
  { id: "target", label: "部署到", type: "choice", required: true, default: "preview", choices: [{ value: "preview" }, { value: "staging" }] },
  { id: "subdomain", label: "子域名", type: "string", required: true, min: 3, max: 24, default: "guide-v2" },
  { id: "keep", label: "保留旧版本", type: "integer", min: 1, max: 10, default: 3 },
  { id: "notify", label: "通知", type: "boolean", default: false },
  { id: "token", label: "token", type: "string", secret: true, required: true },
];

describe("form", () => {
  test("starts from the defaults; a required empty field keeps it from being sent", () => {
    const values = initialValues(FIELDS);
    expect(values).toEqual({ target: "preview", subdomain: "guide-v2", keep: "3", notify: false, token: "" });
    expect(canSubmit(FIELDS, values)).toBe(false);
    expect(canSubmit(FIELDS, { ...values, token: "abc" })).toBe(true);
  });
  test("bounds are checked as typed", () => {
    const keep = FIELDS[2] as FormField;
    expect(fieldError(keep, "12")).toEqual({ key: "range", vars: { min: 1, max: 10 } });
    expect(fieldError(keep, "2.5")).toEqual({ key: "integer" });
    expect(fieldError(keep, "x")).toEqual({ key: "number" });
    expect(fieldError(keep, "")).toBeNull();
    expect(fieldError(FIELDS[1] as FormField, "ab")).toEqual({ key: "length", vars: { min: 3, max: 24 } });
    expect(canSubmit(FIELDS, { ...initialValues(FIELDS), token: "abc", keep: "12" })).toBe(false);
  });
  test("the answer has numbers as numbers; the log masks secrets", () => {
    const answer = answerOf(FIELDS, { ...initialValues(FIELDS), token: "abc" });
    expect(answer).toEqual({ target: "preview", subdomain: "guide-v2", keep: 3, notify: false, token: "abc" });
    expect(maskSecrets(FIELDS, answer).token).toBe("••••");
  });
});
