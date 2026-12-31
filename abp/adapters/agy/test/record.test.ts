import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { agentLab, removeSecrets, scrubRules } from "../../../tools/dev/src/record/lab.js";
import type { Run } from "../../../tools/dev/src/record/profile.js";
import { KIT } from "../../../tools/dev/src/record/profiles.js";
import { Scrubber } from "../../../tools/dev/src/record/scrub.js";
import record from "./record.js";

const legacy = "antigravity-oauth-token";
const unified = "antigravity-oauth-token-unified";

test.each([
  ["legacy only", legacy, false],
  ["unified only", unified, false],
  ["both files", unified, true],
] as const)("the lab uses the fallback path and cleans up after refresh (%s)", (_label, preferred, both) => {
  const dir = mkdtempSync(join(tmpdir(), "agy-login-"));
  try {
    const home = join(dir, "source");
    const lab = agentLab(join(dir, "lab"), "agy");
    const file = (root: string, name: string) => join(root, ".gemini/antigravity-cli", name);
    KIT.put(file(home, preferred), "original");
    if (both) KIT.put(file(home, legacy), "older");
    const agent = record({ ...KIT, realHome: () => home });
    const setup = () => agent.setup(lab, { url: "http://localhost/hooks", token: "test" }, {});
    const copies = setup();
    expect(copies).toEqual([file(lab.home, unified), file(lab.home, legacy)]);
    for (const copy of copies) {
      expect(readFileSync(copy, "utf8")).toBe("original");
      expect(statSync(copy).mode & 0o777).toBe(0o600);
    }
    KIT.put(file(lab.home, unified), "refreshed");
    expect(setup()).toEqual(copies);
    expect(readFileSync(file(lab.home, unified), "utf8")).toBe("refreshed");
    removeSecrets(copies);
    for (const copy of copies) expect(existsSync(copy)).toBe(false);
    expect(readFileSync(file(home, preferred), "utf8")).toBe("original");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed second copy leaves no lab credentials behind", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-login-"));
  try {
    const lab = agentLab(join(dir, "lab"), "agy");
    const source = join(dir, ".gemini/antigravity-cli", unified);
    KIT.put(source, "original");
    const agent = record({
      ...KIT,
      realHome: () => dir,
      copySecret(from, to) {
        KIT.copySecret(from, to);
        if (to.endsWith(legacy)) throw new Error("copy failed");
      },
    });
    expect(() => agent.setup(lab, { url: "http://localhost/hooks", token: "test" }, {})).toThrow("copy failed");
    for (const name of [legacy, unified]) expect(existsSync(join(lab.home, ".gemini/antigravity-cli", name))).toBe(false);
    expect(readFileSync(source, "utf8")).toBe("original");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function joinLike(base: string, ...parts: string[]): string {
  return base.startsWith("/") ? posix.join(base, ...parts) : join(base, ...parts);
}

function linkScrubber(path: string) {
  const lab = agentLab(path, "agy");
  const parent = joinLike(lab.root, "ws", "rewind-remote");
  const ws = { parent, cwd: joinLike(parent, "repo") };
  return new Scrubber(scrubRules(lab, ws, {}, record(KIT).scrub!(lab, ws)));
}

test("animated file links use the configured lab and leave full workspace replacements first", () => {
  const lab = "/mnt/scratch/recordings/custom";
  const scrubber = linkScrubber(lab);
  expect(scrubber.text("file:///mnt/scratch/re\n")).toBe("file:///path/to/\n");
  expect(scrubber.text("file:///mnt/scratch/readme.txt\n")).toBe("file:///path/to/readme.txt\n");
  expect(scrubber.text("file:///private/tmp/other")).toBe("file:///private/tmp/other");
  expect(scrubber.text("unrelated /scratch/\r\n")).toBe("unrelated /scratch/\r\n");
  expect(scrubber.text(`file://${lab}/agy/ws/rewind-remote/repo/hello.txt`)).toBe("file:///path/to/repo/hello.txt");
});

// Keep the synchronized updates that exposed parts of a link. New recordings already have them scrubbed.
function redraws(lab: string, ...frames: string[]) {
  const stream = linkScrubber(lab).stream();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const chunks = frames.map((frame) => `\x1b[?2026h\x1b[4A${frame}\x1b[?2026l`);
  return chunks.map((chunk) => decoder.decode(stream.push(encoder.encode(chunk)))).join("") + decoder.decode(stream.flush());
}

test("rewind-remote redraws the lab link in separate terminal updates", () => {
  const lab = "/private/tmp/recordings/sample";
  const scrubbed = redraws(
    lab,
    "\x1b[24Ce:///private\n\n\n\n\x1b[36D",
    "\x1b[36C/tmp/\r\n⢿  \x1b[94mEditi\x1b[m\n\n\n\x1b[6D",
    "\x1b[41Crecordings/sample/agy/ws\n\n\n\n\x1b[65D",
    `\x1b[10C\x1b]8;;file://${lab}/agy/ws/rewind-remote/repo/keep.txt\x07keep.txt\x1b]8;;\x07`,
  );
  expect(scrubbed).not.toMatch(/private|\/tmp\/|recordings|sample/);
  expect(scrubbed).toContain("C/to/\r\n");
  expect(scrubbed).toContain("lab/agy/ws");
  expect(scrubbed).toContain("file:///path/to/repo/keep.txt");
});

test("file-edit can redraw the middle of the lab directory name after a cursor move", () => {
  const lab = "/private/tmp/recordings-123456/lab";
  const scrubbed = redraws(
    lab,
    "\x1b[12Clo.txt](file:///private/\n\n\n\n\x1b[36D",
    "\x1b[36Ctmp/recordings-\n\x1b[43D",
    "\x1b[48C123456/lab/agy/ws\n\n\n\n\x1b[72D",
    "\x1b[24C:///private/\r\n",
    "\x1b[36Ctmp/recordings-12345\n\n\n\x1b[60D",
    "\x1b[60C6/lab/agy/ws/file-\r\n",
  );
  expect(scrubbed).not.toMatch(/private|tmp\/|recordings|12345|C6\//);
  expect(scrubbed).toContain("lab/agy/ws/file-");
  expect(linkScrubber(lab).text("\x1b[36Ctmp/unrelated\n")).toBe("\x1b[36Ctmp/unrelated\n");
});

test("plan links wrap the directory across a redraw or continue after cursor back", () => {
  const lab = "/private/tmp/sample123/lab";
  const scrubbed = redraws(lab, "\x1b[72C///tmp/sampl\n\n\n\x1b[84D", "\x1b[9Ce123/lab/agy\n", "file:///tmp/sampl\r\n  e123/lab/agy/ws", "\x1b[13De123/lab/agy\r\n");
  expect(scrubbed).not.toMatch(/tmp\/|sampl|e123/);
  expect(scrubbed).toContain("lab/agy/ws");
});

test("a long directory can fill an entire redraw between the file URI and the workspace", () => {
  const lab = "/private/tmp/recording-abcdefghijkl/lab";
  const scrubbed = redraws(
    lab,
    "\x1b[41Ccording-abcd\n\n\n\n\x1b[53D",
    "\x1b[53Cefghijkl/\n\n\n\n\x1b[62D",
    "\x1b[84Cing-\r\n  abcdefgh\x1b[K\r\n",
    "\x1b[44Cding-abcdefghijkl/lab/a\n",
    "file:///private/tmp/recording-\r\n  abcdefgh\x1b[K\r\n",
    "\x1b[85C\x1b[K\r\n  abcdefghijkl\x1b[K\r\n",
    "\x1b[34Cmp/recording\n",
  );
  expect(scrubbed).not.toMatch(/cording|abcd|efgh|ijkl|mp\/record/);
  expect(linkScrubber(lab).text("cording-abcd\n")).toBe("cording-abcd\n");
});

test("redraws can include the middle of either the given or resolved lab name", () => {
  const parent = mkdtempSync(join(tmpdir(), "agy-links-"));
  try {
    const lab = join(parent, "recording-abcdefghijkl");
    const target = join(parent, "recording-mnopqrstuvwx");
    mkdirSync(target);
    symlinkSync(target, lab, "dir");
    const scrubbed = redraws(lab, "\x1b[41Ccording-abcd\n", "\x1b[41Ccording-mnop\n");
    expect(scrubbed).not.toMatch(/cording|abcd|mnop/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a plan link redraw can straddle the lab and the start of the agent directory", () => {
  const lab = "/private/tmp/abcdefgh";
  const scrubbed = redraws(lab, "\x1b[77Cp/abcdefgh/a\n\x1b[77D", "\x1b[48Cp/abcd\n\x1b[51D", "\x1b[48Cp/abcdefgh/\n\n\n\x1b[59D");
  expect(scrubbed).not.toContain("abcd");
});

test("the child approval view can style each half of the path separately", () => {
  const lab = "/private/tmp/abcdefgh";
  const scrubbed = redraws(lab, "\x1b[70C\x1b[94mvate/tmp/abc\x1b[m\n", "\x1b[82C\x1b[94mdefgh/agy/ws\x1b[m\n");
  expect(scrubbed).not.toMatch(/tmp\/|abc|defgh/);
  expect(scrubbed).toContain("\x1b[94mlab/agy/ws\x1b[m");
});

test("a colored child link update can end at the lab separator before the agent name", () => {
  const scrubbed = redraws("/tmp/work-lab/record", "\x1b[71Cin \x1b[94m/tmp/work\x1b[m\n", "\x1b[82C\x1b[94m-lab/record/\x1b[m\n");
  expect(scrubbed).not.toContain("record/");
  expect(scrubbed).toContain("\x1b[94mlab/\x1b[m");
  expect(scrubbed).toContain("\x1b[94m/to/\x1b[m");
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
