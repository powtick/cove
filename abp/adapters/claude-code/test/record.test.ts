import { expect, test } from "bun:test";
import type { Run } from "../../../tools/dev/src/record/profile.js";
import { recordProfiles } from "../../../tools/dev/src/record/profiles.js";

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

test("xcrun errors in tool output hide the macOS per-user temporary path", async () => {
  const { patterns } = await profile();
  const original = "xcrun: cannot open '/private/var/folders/ab/user-123/T/xcrun_db-abc'";
  expect(patterns?.reduce((s, { pattern, to }) => s.replace(pattern, to), original)).toBe("xcrun: cannot open '/path/to/tmp/xcrun_db-abc'");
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
