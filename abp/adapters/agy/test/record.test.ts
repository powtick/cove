import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentLab, scrubRules } from "../../../tools/dev/src/record/lab.js";
import type { Run } from "../../../tools/dev/src/record/profile.js";
import { KIT } from "../../../tools/dev/src/record/profiles.js";
import { Scrubber } from "../../../tools/dev/src/record/scrub.js";
import record from "./record.js";

function linkScrubber(path: string) {
  const lab = agentLab(path, "agy");
  const parent = join(lab.root, "ws", "rewind-remote");
  const ws = { parent, cwd: join(parent, "repo") };
  return new Scrubber(scrubRules(lab, ws, {}, record(KIT).scrub!(lab, ws)));
}

test("animated file links use the configured lab and leave full workspace replacements first", () => {
  const lab = "/mnt/scratch/recordings/custom";
  const scrubber = linkScrubber(lab);
  expect(scrubber.text("file:///mnt/scratch/re\n")).toBe("file:///path/to/re\n");
  expect(scrubber.text("file:///private/tmp/other")).toBe("file:///private/tmp/other");
  expect(scrubber.text("unrelated /scratch/\r\n")).toBe("unrelated /scratch/\r\n");
  expect(scrubber.text(`file://${lab}/agy/ws/rewind-remote/repo/hello.txt`)).toBe("file:///path/to/repo/hello.txt");
});

test("the separate child resume process uses the recording model and effort", async () => {
  const agent = record(KIT);
  const child = "00000000-0000-7000-8000-000000000002";
  const args: string[] = [];
  const run = {
    agent,
    options: { launch: { permissions: "allow" } },
    rec: { hooks: ["parent", child].map((conversationId) => ({ event: "SessionStart", payload: { conversationId } })), until() {} },
    launch() {},
    ready() {},
    snap() {},
    submit() {},
    waitScreenGone() {},
    probe(command: string[]) {
      args.push(...command);
      throw new Error("probe captured");
    },
  } as unknown as Run;
  const scenario = agent.scenarios!.find((s) => s.name === "subagent-resume")!;
  await expect(scenario.run(run)).rejects.toThrow("probe captured");
  expect(args).toEqual(["--conversation", child, "--model", "gemini-4-neon-low", "--print", "Reply only ARCHIVE-RESUMED."]);
});

test("the child follow-up and exit both wait for the parent's report after delivery", async () => {
  const agent = record(KIT);
  const outputs: unknown[] = [];
  const events: string[] = [];
  const message = (content: string, label?: string) =>
    outputs.push({ type: "store_raw", session: "main", record: { channel: "transcript", label, data: { text: JSON.stringify({ type: "SYSTEM_MESSAGE", content }) } } });
  const stop = (conversationId: string) => outputs.push({ type: "store_raw", session: "main", record: { channel: "hook", label: "Stop", data: { text: JSON.stringify({ conversationId }) } } });
  const run = {
    main: "main",
    agent,
    options: { launch: { permissions: "allow" } },
    launch() {},
    ready() {},
    snap() {},
    waitScreenGone() {},
    submit: () => events.push("submit"),
    exitOrKill: () => events.push("exit"),
    rec: {
      hooks: [{ event: "SessionStart", payload: { conversationId: "parent" } }],
      outputs,
      until(_what: string, check: () => boolean) {
        const reply = events.length === 1 ? "ONE-RESULT" : "SECOND-ROUND";
        message(reply, "subagent:writer");
        stop("parent");
        expect(check()).toBe(false);
        message(reply);
        stop("writer");
        expect(check()).toBe(false);
        stop("parent");
        expect(check()).toBe(true);
        events.push(reply);
      },
    },
  } as unknown as Run;
  await agent.scenarios!.find((s) => s.name === "subagent-message")!.run(run);
  expect(events).toEqual(["submit", "ONE-RESULT", "submit", "SECOND-ROUND", "exit"]);
});

test.each(["permission-subagent", "permission-subagent-allow"])("%s waits for the parent before using child controls", async (name) => {
  const agent = record(KIT);
  const cwd = mkdtempSync(join(tmpdir(), "agy-child-"));
  const events: string[] = [];
  const run = {
    agent,
    ws: { cwd },
    options: { launch: { permissions: "allow" } },
    launch() {},
    ready() {},
    hookMark: () => 0,
    submit() {},
    waitScreen: () => events.push("approval"),
    rec: { until: () => events.push("parent") },
    snap(label: string) {
      if (label === "owner") throw new Error("owner captured");
    },
  } as unknown as Run;
  try {
    await expect(agent.scenarios!.find((s) => s.name === name)!.run(run)).rejects.toThrow("owner captured");
    expect(events).toEqual(["approval", "parent"]);
  } finally {
    rmSync(cwd, { recursive: true });
  }
});
