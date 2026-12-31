import { expect, test } from "bun:test";
import { agentLab, scrubRules } from "../../../tools/dev/src/record/lab.js";
import type { Run } from "../../../tools/dev/src/record/profile.js";
import { KIT, recordProfiles } from "../../../tools/dev/src/record/profiles.js";
import { Scrubber } from "../../../tools/dev/src/record/scrub.js";

import record from "./record.js";

async function profile() {
  return (await recordProfiles()).find((p) => p.adapter.id === "claude-code")!;
}

test.each(["queue", "steer-while-working", "steer-long-tool", "steer-with-image"])("%s starts the first prompt without taking local control", async (name) => {
  const agent = record({ ...KIT, background: { ...KIT.background, pipe: () => async () => {} } });
  const calls: string[] = [];
  const started = () => {
    throw new Error("waiting for work");
  };
  const run = {
    agent,
    main: "session",
    launch() {},
    ready() {},
    snap() {},
    oscMark: () => 0,
    hookMark: () => 0,
    client(method: string, params: { input_id: string }) {
      calls.push(method, params.input_id);
    },
    waitOsc: started,
    toolRunning: started,
  } as unknown as Run;
  await expect(agent.scenarios!.find((s) => s.name === name)!.run(run)).rejects.toThrow("waiting for work");
  expect(calls).toEqual(["session/prompt", "foreground"]);
});

test("a child's creation prompt settles before the recorder declines by label", async () => {
  const agent = await profile();
  const calls: string[] = [];
  const run = {
    agent: { dialect: {} },
    launch() {},
    ready() {},
    submit() {},
    waitScreen() {},
    waitHook() {
      calls.push("hook");
    },
    async quiet() {
      calls.push("settled");
    },
    snap() {},
    keys(key: string) {
      calls.push(key);
    },
    choose(label: RegExp) {
      for (const option of ["Yes", "Yes, and switch to accept edits", "No"]) if (label.test(option)) calls.push(option);
    },
    waitScreenGone() {
      calls.push("closed");
    },
    exitOrKill() {},
  } as unknown as Run;
  await agent.scenarios!.find((s) => s.name === "permission-subagent")!.run(run);
  expect(calls).toEqual(["hook", "settled", "No", "closed"]);
});

test.each([
  ["ls -la /home/guessed-user/workspace", "ls -la /path/to/other-home/workspace"],
  ["wrapped\n/home/.claude", "wrapped\n/user/.claude"],
  ["cd /scratch/lab/claude/home/.claude", "cd /path/to/user/.claude"],
  ["ls -la /Users/example", "ls -la /path/to/other-home"],
  ["ls -la /Users/guessed-user/workspace", "ls -la /path/to/other-home/workspace"],
  ["ls -la /Users/someone/ 2>/dev/null", "ls -la /path/to/other-home/ 2>/dev/null"],
])("the recorder hides guessed home paths in commands (%s)", async (original, scrubbed) => {
  const { patterns } = await profile();
  const lab = agentLab("/scratch/lab", "claude");
  const rules = scrubRules(lab, { parent: "/scratch/run", cwd: "/scratch/run/repo" }, {});
  expect(new Scrubber(rules, patterns).text(original)).toBe(scrubbed);
});

test.each(["working", "clear"])("after Stop, wait for idle while the last OSC state is %s", async (state) => {
  const agent = await profile();
  const calls: string[] = [];
  const process: { state: string; alive: boolean } = { state, alive: true };
  const run = {
    p: () => process,
    async ready(_timeout: number, session: string) {
      expect(session).toBe("created");
      process.state = "idle";
    },
    keysTo(_session: string, key: string) {
      calls.push(`${key} when ${process.state}`);
    },
    async waitScreen(message: RegExp) {
      if (!message.test("again to exit")) throw new Error("no background work");
    },
    exited() {},
  } as unknown as Run;
  await agent.exit(run, "created");
  expect(calls).toEqual(["ctrl+c when idle", "ctrl+c when idle"]);
});
