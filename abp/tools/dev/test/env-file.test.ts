import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findAgent } from "../src/agents.js";
import { loadAgentEnv } from "../src/env-file.js";

const dir = mkdtempSync(join(tmpdir(), "abp-dev-env-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, text: string) => {
  const path = join(dir, name);
  writeFileSync(path, text);
  chmodSync(path, 0o600);
  return path;
};

test("variables are picked per agent; aliases add to the adapter id", () => {
  const path = file("env.json", JSON.stringify({ "claude-code": { A: "1", B: "2" }, claude: { B: "3" }, codex: { C: "4" } }));
  expect(loadAgentEnv(path, findAgent("claude")!)).toEqual({ vars: { A: "1", B: "3" }, warnings: [] });
  expect(loadAgentEnv(path, findAgent("codex")!).vars).toEqual({ C: "4" });
  expect(loadAgentEnv(path, findAgent("echo")!).vars).toEqual({});
  expect(loadAgentEnv(join(dir, "missing.json"), findAgent("codex")!).vars).toEqual({});
});

test("a malformed file is an error that does not quote its values", () => {
  const secret = "do-not-print-me";
  for (const text of [`{"codex": {"KEY": 1, "X": "${secret}"}}`, `{"codex": ["${secret}"]}`, `not json ${secret}`]) {
    const path = file("bad.json", text);
    let message = "";
    try {
      loadAgentEnv(path, findAgent("codex")!);
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(secret);
  }
});

test("a file other users can read gets a warning", () => {
  const path = file("open.json", "{}");
  chmodSync(path, 0o644);
  expect(loadAgentEnv(path, findAgent("codex")!).warnings.length).toBe(1);
});
