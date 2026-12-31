// Plugins in words, and a tool's arguments to try it by hand.
import { describe, expect, test } from "bun:test";
import type { Plugin, PluginManifest } from "@cove/backend/ops";
import { makeT } from "../../design/strings/format.js";
import { CoveError } from "../src/renderer/src/data/link";
import { additions } from "../src/renderer/src/plugins/additions";
import { readPicture, usePictures } from "../src/renderer/src/plugins/pictures";
import { failureText, pluginTool, troubleOf } from "../src/renderer/src/plugins/text";
import { argumentsOf, blankArguments, canTry, parsedArguments } from "../src/renderer/src/plugins/tool-arguments";
import strings from "../src/shared/strings.json";

const t = makeT(strings.zh);
const NOW = "2026-12-05T10:30:00Z";
const plugin = (given: Partial<Plugin>): Plugin => ({
  id: "p",
  kind: "mail",
  key: "mail",
  name: "Mail",
  description: "Mail",
  installed_version: "1.0.0",
  state: "running",
  tools: [],
  has_login: true,
  has_settings: false,
  created_at: NOW,
  version: 1,
  ...given,
});

const manifest: PluginManifest = { schema: 1, id: "mail", name: "Mail", description: "Mail", version: "1.0.0", server: ["bun"], hosts: [], login: false, config: [], events: [], tools: [] };

describe("what stops a plugin", () => {
  test("a working one says nothing", () => {
    for (const state of ["running", "starting"] as const) expect(troubleOf(t, plugin({ state }), NOW)).toBeNull();
  });

  test("an expired sign-in says for how many whole days nothing came", () => {
    const text = (lastEventAt?: string) => troubleOf(t, plugin({ state: "login_expired", ...(lastEventAt && { last_event_at: lastEventAt }) }), NOW)?.text;
    expect(text()).toBe("登录已过期");
    expect(text("2026-12-05T08:00:00Z")).toBe("登录已过期");
    expect(text("2026-12-04T08:00:00Z")).toBe("登录已过期，1 天未收到事件");
    expect(text("2026-12-03T08:12:00Z")).toBe("登录已过期，2 天未收到事件");
  });

  test("what a person left unfinished or turned off is no error", () => {
    for (const state of ["needs_login", "needs_settings", "disabled"] as const) expect(troubleOf(t, plugin({ state }), NOW)?.quiet).toBe(true);
    expect(troubleOf(t, plugin({ state: "failed" }), NOW)).toMatchObject({ remedy: "restart" });
    expect(troubleOf(t, plugin({ problem: "offline since 9:00" }), NOW)).toEqual({ text: "offline since 9:00" });
  });
});

test("an error is one sentence, with the hub's own words only in the details", () => {
  const say = (name: string, data = {}) => failureText(t, new CoveError(name, data), "plugins.errors.add");
  expect(say("library_unreachable", { reason: "not_found" }).message).toBe("找不到这个仓库");
  expect(say("plugin_invalid", { field: "cove-plugin.json", reason: "missing" }).message).toBe("这里没有插件");
  expect(say("plugin_invalid", { field: "version", reason: "bad" })).toEqual({ message: "无法使用这个插件：清单有误", detail: "plugin_invalid · version · bad" });
  expect(say("connection_lost").message).toBe("无法连接中枢");
  expect(say("something_new")).toEqual({ message: "无法添加", detail: "something_new" });
  expect(failureText(t, new TypeError("x"), "plugins.errors.add")).toEqual({ message: "无法添加", detail: "internal" });
});

test("an update says what it adds, and nothing when it adds nothing", () => {
  const before = { ...manifest, hosts: ["a"], config: [{ key: "room", label: "Room", type: "text" as const }] };
  expect(additions(before, { ...before, version: "2.0.0", hosts: [] })).toBeNull();
  const after = {
    ...before,
    hosts: ["a", "b"],
    events: [{ type: "sent", name: "Sent" }],
    tools: [{ name: "send", title: "Send", description: "Sends", input_schema: {} }],
    // A setting that only now became required has to be filled in too.
    config: [{ key: "room", label: "Room", type: "text" as const, required: true }],
  };
  expect(additions(before, after)).toEqual({ hosts: ["b"], events: ["Sent"], tools: ["Send"], settings: ["Room"] });
});

test("a session's step names a plugin's tool in the plugin's words", () => {
  const lark = plugin({ key: "lark-2", name: "飞书", tools: [{ name: "send__now", title: "发送消息" }] });
  expect(pluginTool([lark], { server: "cove", tool: "lark-2__send__now" })?.title).toBe("飞书 · 发送消息");
  for (const mcp of [undefined, { server: "docs", tool: "lark-2__send__now" }, { server: "cove", tool: "gone__send" }, { server: "cove", tool: "lark-2__other" }])
    expect(pluginTool([lark], mcp)).toBeUndefined();
});

test("a tool's arguments start with the required ones and have to be one object", () => {
  const schema = { type: "object", properties: { to: { type: "string", description: "Who" }, text: { type: "string" } }, required: ["to"] };
  expect(argumentsOf(schema)).toEqual([
    { name: "to", text: "Who" },
    { name: "text", text: "" },
  ]);
  expect(JSON.parse(blankArguments(schema))).toEqual({ to: "" });
  expect(parsedArguments('{"to":"a"}')).toEqual({ to: "a" });
  for (const text of ["", "[]", '"a"', "{to"]) expect(parsedArguments(text)).toBeUndefined();
});

test("a plugin's picture is read once and is there at once from then on; one that could not be read is asked for again", async () => {
  const shown = () => usePictures.getState().hash;
  let asked = 0;
  const read = (png: string | null) => () => {
    asked++;
    return png === null ? Promise.reject(new CoveError("not_connected")) : Promise.resolve({ png });
  };
  const first = readPicture("hash", read(null));
  // Not known yet is not the same as none: only then does the module's mark stand in.
  expect(shown()).toBeUndefined();
  await Promise.all([first, readPicture("hash", read("other"))]);
  expect([shown(), asked]).toEqual([null, 1]);
  await readPicture("hash", read("AA"));
  await readPicture("hash", read("BB"));
  expect([shown(), asked]).toEqual(["data:image/png;base64,AA", 2]);
});

test("trying a tool omits optional file fields and requires a device when a file is mandatory", () => {
  const file = { type: "string", format: "file" };
  const schema = { type: "object", properties: { copy: file, docs: { type: "array", items: file }, note: { type: "string" } }, required: ["note"] };
  expect(canTry(schema)).toBe(true);
  expect(argumentsOf(schema)).toEqual([{ name: "note", text: "" }]);
  expect(JSON.parse(blankArguments(schema))).toEqual({ note: "" });
  for (const key of ["copy", "docs"]) {
    const required = { ...schema, required: [key] };
    expect(canTry(required)).toBe(false);
    expect(blankArguments(required)).toBe("{}");
  }
});
