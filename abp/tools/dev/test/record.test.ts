// The recorder without a real agent: the scrubber, the scrubbed file views,
// the emulator's answers to terminal queries, and a whole recording of the
// fake echo agent in a real PTY whose bridge.jsonl replays to exactly what
// was stored, with no temporary path left in it.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import echo from "@agent-bridge/adapter-echo";
import { BridgeInputSchema, exportSession } from "@agent-bridge/bridge";
import { agentWrites, type Fixture, runBridgeReplay } from "@agent-bridge/conformance";
import { parseCast, parseRawRecord } from "@agent-bridge/raw";

import { Emulator } from "../src/record/emulator.js";
import { ScrubbedFiles } from "../src/record/files.js";
import { HOOK_TOKEN, Recorder } from "../src/record/recorder.js";
import { Run } from "../src/record/run.js";
import { normalizeHelp, Scrubber } from "../src/record/scrub.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "abp-record-")));
  dirs.push(dir);
  return dir;
};

const ECHO_AGENT = join(import.meta.dir, "../src/echo-agent.ts");
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

test("the recording preserves help indentation and clears padding on blank lines", () => {
  expect(normalizeHelp("  --help\n    show help\n    \n  --version\n")).toBe("  --help\n    show help\n\n  --version\n");
});

test.each([
  ["prefix /private/var/folders/z0/id_987-xyz", "prefix /path/to/tmp"],
  ["cache /var/folders/aa/user-id/C/file", "cache /path/to/tmp/C/file"],
  ["xcrun: cannot open '/private/var/folders/ab/user-123/T/xcrun_db-abc'", "xcrun: cannot open '/path/to/tmp/xcrun_db-abc'"],
  ["cache file '/var/folders/ab/user-123\n  /T/xcrun_db-abc'", "cache file '/path/to/tmp\n  /T/xcrun_db-abc'"],
  ["python3: could not create cache file '/var/folders/x9/example/T/file'", "python3: could not create cache file '/path/to/tmp/file'"],
])("the recorder scrubs macOS cache paths from tool errors (%s)", (original, scrubbed) => {
  const scrubber = new Scrubber([]);
  expect(scrubber.text(original)).toBe(scrubbed);
  for (let split = 1; split < original.length; split++) {
    const stream = scrubber.stream();
    expect(text(stream.push(bytes(original.slice(0, split)))) + text(stream.push(bytes(original.slice(split)))) + text(stream.flush())).toBe(scrubbed);
  }
});

test("a longer workspace rule still wins when terminal bytes arrive one at a time", () => {
  const cwd = "/private/var/folders/ab/host-cache/T/lab/repo";
  const stream = new Scrubber([{ from: cwd, to: "/path/to/repo" }]).stream();
  let out = "";
  for (const byte of bytes(`${cwd}/x /var/folders/ab/host-cache/T/x`)) out += text(stream.push(Uint8Array.of(byte)));
  expect(out + text(stream.flush())).toBe("/path/to/repo/x /path/to/tmp/x");
});

test("scrubbing replaces paths, addresses and OSC 7501 messages, and turns placeholders back for the agent", () => {
  const scrubber = new Scrubber([
    { from: "/tmp/lab/ws/repo", to: "/path/to/repo", reverse: true },
    { from: "/tmp/lab/user-dir", to: "/path/to/user", reverse: true },
    { from: "secret-host", to: "example-host" },
  ]);
  expect(scrubber.text("cd /tmp/lab/ws/repo && ls /tmp/lab/user-dir/.x on secret-host")).toBe("cd /path/to/repo && ls /path/to/user/.x on example-host");
  expect(scrubber.text("mail someone@mailhost.net or noreply@x.com")).toBe("mail user@example.com or noreply@x.com");
  const msg = btoa("Approve Bash: ls /tmp/lab/ws/repo");
  const scrubbed = scrubber.text(`\x1b]7501;state=blocked:kind=permission:msg=${msg}\x07`);
  expect(atob(/msg=([^\x07]+)/.exec(scrubbed)![1]!)).toBe("Approve Bash: ls /path/to/repo");
  expect(scrubber.unscrubText("cat /path/to/repo/a")).toBe("cat /tmp/lab/ws/repo/a");
  // Invalid UTF-8 passes through.
  expect([...scrubber.bytes(Uint8Array.of(0xff, 0x2f, 0xfe))]).toEqual([0xff, 0x2f, 0xfe]);
});

test("a scrubbed stream holds back what may complete a match, across any split", () => {
  const scrubber = new Scrubber([{ from: "/tmp/lab/user-dir", to: "/path/to/user" }]);
  const input = `start /tmp/lab/user-dir/x \x1b]7501;state=done:msg=${btoa("/tmp/lab/user-dir")}\x07 end`;
  for (let split = 1; split < input.length; split++) {
    const stream = scrubber.stream();
    const out = text(stream.push(bytes(input.slice(0, split)))) + text(stream.push(bytes(input.slice(split)))) + text(stream.flush());
    expect(out).toBe(scrubber.text(input));
  }
});

test("record files are served scrubbed, complete lines only, with sizes and offsets of the scrubbed bytes", async () => {
  const dir = temp();
  const real = join(dir, "home", "log.jsonl");
  mkdirSync(join(dir, "home"), { recursive: true });
  const scrubber = new Scrubber([{ from: join(dir, "home"), to: "/path/to/user", reverse: true }]);
  const files = new ScrubbedFiles(scrubber, (line) => line.replace("big", "small"));
  const fs = files.fs();
  writeFileSync(real, `{"cwd":"${join(dir, "home")}","x":"big"}\n{"partial`);
  const path = "/path/to/user/log.jsonl";
  const first = `{"cwd":"/path/to/user","x":"small"}\n`;
  expect((await fs.stat!(path))?.size).toBe(first.length);
  expect(text((await fs.read(path, 0, 1000))!)).toBe(first);
  appendFileSync(real, `":1}\n`);
  expect(text((await fs.read(path, first.length, 1000))!)).toBe(`{"partial":1}\n`);
  expect(await fs.list!("/path/to/user")).toEqual(["log.jsonl"]);
});

test("the emulator answers terminal queries, except the ones the adapter says never to answer", async () => {
  const answers: string[] = [];
  const plain = new Emulator({ cols: 20, rows: 3, answer: (a) => answers.push(a) });
  plain.feed(bytes("\x1b[c\x1b[6n\x1b]11;?\x1b\\\x1b[>q\x1b]7501;?\x07\x1b[?u"));
  await plain.drained();
  expect(answers.join("|")).toContain("\x1b[?1;2c");
  expect(answers.some((a) => a.endsWith("R"))).toBe(true);
  expect(answers.some((a) => a.startsWith("\x1b]11;rgb:"))).toBe(true);
  expect(answers.some((a) => a.startsWith("\x1bP>|"))).toBe(true);
  // Neither the OSC 7501 probe (the bridge answers it) nor the Kitty keyboard query.
  expect(answers.some((a) => a.includes("7501") || a.endsWith("u"))).toBe(false);
  const quiet: string[] = [];
  const never = new Emulator({ cols: 20, rows: 3, quirks: { answer: { da1: "never", dsr_cursor: "never" } }, answer: (a) => quiet.push(a) });
  never.feed(bytes("\x1b[c\x1b[6n"));
  await never.drained();
  expect(quiet).toEqual([]);
  // Dim, inverse and bold runs come with the screen.
  never.feed(bytes("\x1b[2mdim\x1b[0m \x1b[7mrev\x1b[0m"));
  await never.drained();
  expect(never.snapshot().styles?.[0]).toEqual([
    { start: 0, length: 3, dim: true },
    { start: 4, length: 3, inverse: true },
  ]);
  plain.close();
  never.close();
});

test("a recording of the echo agent replays to exactly what it stored, with the temporary paths scrubbed", async () => {
  const root = temp();
  const home = join(root, "home");
  const cwd = join(root, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const scrubber = new Scrubber([
    { from: cwd, to: "/path/to/repo", reverse: true },
    { from: home, to: "/path/to/user", reverse: true },
    { from: root, to: "/path/to" },
  ]);
  const rec = new Recorder({ adapter: echo, scrubber, config: { transcript_poll_ms: 0 } });
  await rec.start();
  const session = "019b76da-a800-70a1-a2a3-a4a5a6a7a801";
  const spec = echo.forms.terminal!.launch!({ abp_session: session, mode: "new", cwd, hooks: { url: rec.hookUrl, token: HOOK_TOKEN } });
  if (!spec.ok) throw new Error(spec.error);
  const proc = rec.spawn(
    session,
    { argv: [process.execPath, ECHO_AGENT, ...spec.value.args], env: { PATH: process.env.PATH ?? "", HOME: home, TERM: "xterm-256color", ...spec.value.env }, cwd },
    { cols: 60, rows: 10 },
  );
  await rec.open({
    id: session,
    agent: "echo",
    source: "terminal",
    agent_version: "1.0.0",
    terminal: { writable: true, cols: 60, rows: 10, screen: true, local_view: true },
    run: "pty-1",
    installed_hooks: ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"],
  });
  await rec.until("the probe answered", () => proc.oscSeen.some((s) => s.state === "idle"), 20_000);
  rec.paste(session, "hello");
  rec.keys(session, "enter");
  await rec.until("the answer", () => proc.oscSeen.some((s) => s.state === "done") && proc.emulator.text().includes("echo: hello"), 20_000);
  rec.keys(session, "ctrl+d");
  await rec.until("the exit reported", () => rec.closed.has(session), 20_000);
  await rec.stop();

  const exported = await exportSession(rec.store, session, { cols: 60, rows: 10 });
  if (!exported.ok) throw new Error(exported.error);
  const raw = exported.value["raw.jsonl"]
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const r = parseRawRecord(JSON.parse(l));
      if (!r.ok) throw new Error(String(r.error));
      return r.value;
    });
  expect(raw.filter((r) => r.channel === "transcript").length).toBeGreaterThan(1);
  const cast = parseCast(exported.value["term.cast"]!);
  if (!cast.ok) throw new Error("bad cast");
  const bridge = rec.inputs.map((i) => BridgeInputSchema.parse(BridgeInputSchema.encode(i)));
  const fixture: Fixture = {
    id: { agent: "echo", version: "1.0.0", scenario: "recorded" },
    dir: "/path/to/fixture",
    meta: { agent: "echo", agent_version: "1.0.0", source: "terminal", home: "/path/to/user", hook_token: HOOK_TOKEN, config: rec.config },
    raw,
    bridge,
    cast: cast.value,
    expectedWrites: agentWrites(rec.outputs),
    screens: [],
  };
  expect(runBridgeReplay(echo, fixture)).toEqual({ kind: "pass" });
  const everything = JSON.stringify(rec.inputs.map((i) => BridgeInputSchema.encode(i))) + exported.value["raw.jsonl"] + exported.value["term.cast"];
  expect(everything).not.toContain(root);
  expect(atobAll(everything)).not.toContain(root);
});

/** Every base64 run decoded, joined: what the recorder's last check looks at too. */
function atobAll(s: string): string {
  return (s.match(/[A-Za-z0-9+/]{16,}={0,2}/g) ?? [])
    .map((t) => {
      try {
        return atob(t);
      } catch {
        return "";
      }
    })
    .join("\n");
}

test("rewind waits for a quiet transcript view to close before recording the result", async () => {
  const snapshots: string[] = [];
  let screen = "Browsing transcript";
  const run = {
    agent: { dialect: { rewind: { view: /Browsing transcript/ } } },
    screen: () => screen,
    keys() {},
    async quiet() {},
    rec: {
      until(_what: string, found: () => boolean) {
        if (!found()) screen = "Conversation reverted to this point";
        expect(found()).toBe(true);
      },
    },
    waitScreenGone: Run.prototype.waitScreenGone,
    snap() {
      snapshots.push(screen);
    },
  } as unknown as Run;
  await Run.prototype.rewindTo.call(run, "two");
  expect(snapshots).toEqual(["Browsing transcript", "Conversation reverted to this point"]);
});
