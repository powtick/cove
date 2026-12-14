#!/usr/bin/env bun
// A fake terminal agent that speaks what the echo adapter expects, so
// `bun run dev echo` and the dev tool's tests run without a real agent.
//
//   echo-agent [--hooks <json>] [--session <id>] [--resume] [--version]
//
// - Hooks (`--hooks`, from the adapter's launch arguments): SessionStart
//   (with the record file), UserPromptSubmit, PermissionRequest (answered by
//   the bridge when a client answers), Stop and SessionEnd, POSTed as JSON
//   to each configured URL with its headers (including X-ABP-Session).
// - Record file: `$HOME/.echo/sessions/<id>.jsonl`, lines in echo's format:
//   a session header first (`{"type":"session","id","cwd","created_at"}`),
//   then `{"type":"agent","id","text"}`, tool calls and results, ….
// - OSC 7501: probes at start; reports `working` / `done` / `idle` once the
//   probe was answered.
// - Screen: a `> ` input line at the bottom. Enter submits; while working,
//   Enter steers into the running turn. Escape (or Ctrl-C) interrupts a
//   turn; Ctrl-C or Ctrl-D when idle exits.
// - Prompts: `sleep <seconds>` keeps the turn running; `tool <name>` runs a
//   fake tool; `ask <tool>` asks for permission first; `stream <text>`
//   streams the answer; `/config <id> <value>`, `/compact`, `/rewind <turn>`
//   and `/exit` act like commands; anything else is answered `echo: <prompt>`.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const VERSION = "1.0.0";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

interface HookTarget {
  event: string;
  url: string;
  headers: Record<string, string>;
}
const hooks: HookTarget[] = (() => {
  try {
    const parsed = JSON.parse(flag("--hooks") ?? "{}") as { hooks?: HookTarget[] };
    return Array.isArray(parsed.hooks) ? parsed.hooks : [];
  } catch {
    return [];
  }
})();
const session = flag("--session") ?? `echo-${process.pid}`;
const sessionsDir = join(process.env.HOME ?? homedir(), ".echo", "sessions");
const transcript = join(sessionsDir, `${session}.jsonl`);
mkdirSync(sessionsDir, { recursive: true });

const out = (text: string) => process.stdout.write(text);
const record = (line: object) => appendFileSync(transcript, `${JSON.stringify(line)}\n`);
// A new record file starts with the session header (what importing the history reads).
if (!existsSync(transcript)) record({ type: "session", id: session, cwd: process.cwd(), created_at: new Date().toISOString() });

let hookChain: Promise<unknown> = Promise.resolve();
/** Calls the hooks of an event in order; resolves with the first JSON reply body, if any. */
function hook(event: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown> | undefined> {
  const body = JSON.stringify({ event, session_id: session, transcript_path: transcript, ...extra });
  const call = hookChain.then(async () => {
    let reply: Record<string, unknown> | undefined;
    for (const h of hooks.filter((x) => x.event === event)) {
      try {
        const response = await fetch(h.url, { method: "POST", headers: { "content-type": "application/json", ...h.headers }, body });
        const text = await response.text();
        if (text !== "" && reply === undefined) reply = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // The product may be gone; an agent carries on without it.
      }
    }
    return reply;
  });
  hookChain = call.catch(() => undefined);
  return call;
}

let probeAnswered = false;
const report = (state: string) => {
  if (probeAnswered) out(`\x1b]7501;state=${state}:app=echo\x07`);
};

let line = "";
let working = false;
let ids = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: { resolve: (answer: string) => void } | undefined;
const nextId = (prefix: string) => `${prefix}${++ids}`;

const renderInput = () => out(`\r\x1b[2K> ${line}`);

function finishTurn(text: string): void {
  timer = undefined;
  working = false;
  out(`\r\x1b[2K${text}\r\n`);
  record({ type: "agent", id: nextId("m"), text });
  void hook("Stop");
  report("done");
  renderInput();
}

async function permission(tool: string): Promise<boolean> {
  out(`\r\x1b[2K[p${ids + 1}] Allow ${tool}? [y/a/n]\r\n`);
  const id = nextId("p");
  const local = new Promise<string>((resolve) => (pending = { resolve }));
  const remote = hook("PermissionRequest", { id, tool, input: { command: tool } }).then((reply) => (typeof reply?.decision === "string" ? reply.decision : undefined));
  const answer = await Promise.race([local, remote.then((d) => d ?? local)]);
  pending = undefined;
  const allowed = answer === "allow" || answer === "y" || answer === "a";
  if (answer === "y" || answer === "a" || answer === "n") record({ type: "answer", interaction: id, option: answer === "n" ? "deny" : answer === "a" ? "always" : "allow" });
  return allowed;
}

async function runTool(name: string, ask: boolean): Promise<void> {
  const id = nextId("c");
  record({ type: "tool_call", id, name, kind: "execute", title: `Run ${name}`, input: { command: name } });
  if (ask && !(await permission(name))) {
    record({ type: "tool_result", id, status: "denied", output: "" });
    return finishTurn("not allowed");
  }
  record({ type: "tool_result", id, status: "completed", output: `ran ${name}` });
  finishTurn(`ran ${name}`);
}

function submit(text: string): void {
  if (text.trim() === "") {
    out("\r\n");
    renderInput();
    return;
  }
  if (working) {
    // Steering: the agent takes it into the running turn.
    out(`\r\x1b[2K(noted: ${text})\r\n`);
    void hook("UserPromptSubmit", { prompt: text });
    renderInput();
    return;
  }
  const command = /^\/(\w+)\s*(.*)$/.exec(text.trim());
  if (command) {
    const [, name, args] = command;
    if (name === "exit") return void exit(0);
    if (name === "compact") record({ type: "compaction" });
    if (name === "config") {
      const [id, value] = (args ?? "").split(/\s+/);
      record({ type: "config", id, value });
    }
    if (name === "rewind") record({ type: "rewind", to: (args ?? "").trim() });
    out(`\r\n(${name})\r\n`);
    renderInput();
    return;
  }
  working = true;
  out(`\r\n`);
  void hook("UserPromptSubmit", { prompt: text });
  report("working");
  out("working...\r\n");
  renderInput();
  const sleep = /^sleep (\d+(?:\.\d+)?)$/.exec(text.trim());
  const tool = /^(tool|ask) (\S+)$/.exec(text.trim());
  const stream = /^stream (.+)$/.exec(text.trim());
  if (tool) {
    timer = setTimeout(() => void runTool(tool[2]!, tool[1] === "ask"), 100);
    return;
  }
  if (stream) {
    const id = nextId("m");
    const words = stream[1]!.split(" ");
    record({ type: "agent", id, text: "", final: false });
    words.forEach((word, i) => {
      setTimeout(() => record({ type: "agent_delta", id, append: `${i > 0 ? " " : ""}${word}` }), 50 * (i + 1));
    });
    timer = setTimeout(
      () => {
        record({ type: "agent", id, text: stream[1] });
        timer = undefined;
        working = false;
        void hook("Stop");
        report("done");
        renderInput();
      },
      50 * (words.length + 2),
    );
    return;
  }
  const ms = sleep ? Math.min(Number(sleep[1]) * 1000, 120_000) : 300;
  timer = setTimeout(() => finishTurn(sleep ? `slept ${sleep[1]}s` : `echo: ${text}`), ms);
}

function interrupt(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  working = false;
  out(`\r\x1b[2Kinterrupted\r\n`);
  void hook("Stop", { interrupted: true });
  report("idle");
  renderInput();
}

async function exit(code: number): Promise<never> {
  out("\x1b[?2004l\r\n");
  await hook("SessionEnd");
  process.exit(code);
}

// Input: raw bytes from the terminal.
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const PROBE = /\x1b\]7501;\?[^\x07\x1b]*(?:\x07|\x1b\\)/g;
let pasting = false;

function onInput(chunk: string): void {
  if (PROBE.test(chunk)) {
    PROBE.lastIndex = 0;
    chunk = chunk.replace(PROBE, "");
    if (!probeAnswered) {
      probeAnswered = true;
      report(working ? "working" : "idle");
    }
  }
  let i = 0;
  while (i < chunk.length) {
    if (chunk.startsWith(PASTE_START, i)) {
      pasting = true;
      i += PASTE_START.length;
      continue;
    }
    if (chunk.startsWith(PASTE_END, i)) {
      pasting = false;
      i += PASTE_END.length;
      renderInput();
      continue;
    }
    const ch = chunk[i]!;
    if (pasting) {
      line += ch === "\r" || ch === "\n" ? " " : ch;
      i++;
      continue;
    }
    if (pending && (ch === "y" || ch === "a" || ch === "n")) {
      i++;
      pending.resolve(ch);
      continue;
    }
    if (ch === "\x1b") {
      // A lone Escape interrupts; other escape sequences (arrows, focus…) are skipped.
      const rest = chunk.slice(i + 1);
      const seq = /^(\[[0-9;?]*[ -/]*[@-~]|O.|\][^\x07]*\x07)/.exec(rest);
      if (seq) {
        i += 1 + seq[0].length;
        continue;
      }
      i++;
      if (working) interrupt();
      continue;
    }
    i++;
    if (ch === "\r" || ch === "\n") {
      const text = line;
      line = "";
      submit(text);
    } else if (ch === "\x03") {
      if (working) interrupt();
      else void exit(0);
    } else if (ch === "\x04") {
      if (line === "") void exit(0);
    } else if (ch === "\x7f" || ch === "\b") {
      line = line.slice(0, -1);
      renderInput();
    } else if (ch >= " ") {
      line += ch;
      out(ch);
    }
  }
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => onInput(chunk));
process.stdin.on("end", () => void exit(0));
process.on("SIGHUP", () => process.exit(0));
process.on("SIGTERM", () => void exit(0));

out("\x1b[?2004h");
out("\x1b]7501;?\x07");
out(`Echo ${VERSION}: a fake agent for the ABP dev tool. Type a prompt and press Enter.\r\n`);
void hook("SessionStart", { title: "Echo", ...(argv.includes("--resume") ? { source: "resume" } : {}) });
renderInput();
