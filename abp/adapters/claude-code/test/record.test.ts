import { expect, test } from "bun:test";
import { agentLab, scrubRules } from "../../../tools/dev/src/record/lab.js";
import type { Run } from "../../../tools/dev/src/record/profile.js";
import { recordProfiles } from "../../../tools/dev/src/record/profiles.js";
import { Scrubber } from "../../../tools/dev/src/record/scrub.js";

async function profile() {
  return (await recordProfiles()).find((p) => p.adapter.id === "claude-code")!;
}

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
  ["xcrun: cannot open '/private/var/folders/ab/user-123/T/xcrun_db-abc'", "xcrun: cannot open '/path/to/tmp/xcrun_db-abc'"],
  ["cache file '/var/folders/ab/user-123\n  /T/xcrun_db-abc'", "cache file '/path/to/tmp\n  /T/xcrun_db-abc'"],
  ["ls -la /home/guessed-user/workspace", "ls -la /path/to/other-home/workspace"],
  ["wrapped\n/home/.claude", "wrapped\n/user/.claude"],
  ["cd /scratch/lab/claude/home/.claude", "cd /path/to/user/.claude"],
  ["ls -la /Users/example", "ls -la /path/to/other-home"],
  ["ls -la /Users/guessed-user/workspace", "ls -la /path/to/other-home/workspace"],
  ["ls -la /Users/someone/ 2>/dev/null", "ls -la /path/to/other-home/ 2>/dev/null"],
])("the recorder hides per-user paths in commands and tool output (%s)", async (original, scrubbed) => {
  const { patterns } = await profile();
  const lab = agentLab("/scratch/lab", "claude");
  const rules = scrubRules(lab, { parent: "/scratch/run", cwd: "/scratch/run/repo" }, {});
  expect(new Scrubber(rules, patterns).text(original)).toBe(scrubbed);
});

test("a Stop hook can arrive while the terminal still interprets Ctrl-C as interrupt", async () => {
  const agent = await profile();
  const calls: string[] = [];
  const process = { state: "working", alive: true };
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
