import { expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codex, TESTED_VERSIONS } from "@agent-bridge/adapter-codex";
import { World } from "@agent-bridge/conformance";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { createTerminalCallbacks, type LateRefs } from "../../src/node/runtime-builders.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { beforeAttachExit } from "../../src/node/terminal/session-types.js";
import { SessionTerminals } from "../../src/node/terminal/sessions.js";
import { TERMINAL_FRAME_TIMEOUT_MS } from "../../src/shared/constants.js";
import { FakeClock, FakeScheduler } from "./helpers.js";
import { FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const begin = "\x1b[?2026h";
const end = "\x1b[?2026l";
const clear = "\x1b[2J\x1b[H";
const session = "01a20000-0000-7000-8000-000000000001";
const size = { cols: 160, rows: 30 };

async function attached() {
  const dir = mkdtempSync(join(tmpdir(), "terminal-frames-"));
  const world = new World({ adapters: [codex] });
  await world.open({ id: session, agent: codex.id, agent_version: TESTED_VERSIONS.at(-1), terminal: { ...size, writable: true, screen: true } });
  const host = new FakeTerminalHost();
  const scheduler = new FakeScheduler(new FakeClock());
  const refs: LateRefs = { bridge: world.bridge };
  const terminals = await SessionTerminals.open({ records: new TerminalRecords(join(dir, "terminals.json")), host, scheduler, callbacks: createTerminalCallbacks(refs, host) });
  refs.terminals = terminals;
  onTestFinished(() => {
    terminals.close();
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await terminals.start({ ...size, session, run: "run", agent: codex.id, program: "fake", args: [], env: {} });
  const terminal = host.daemon.addressOf(session);
  const screen = spyOn(world.bridge, "onScreen");
  const bytes = spyOn(world.bridge, "onTerminalOutput");
  const output = async (text: string) => {
    host.daemon.output(terminal, utf8Encode(text));
    await terminals.settled(session);
    await world.settle();
  };
  const frames = () => screen.mock.calls.map(([, snapshot]) => snapshot.lines.filter(Boolean));
  return { terminals, scheduler, world, output, frames, bytes, daemon: host.daemon, terminal };
}

test("a two-part paint forwards bytes and answers queries before publishing its screen", async () => {
  const { terminals, terminal, daemon, output, frames, bytes } = await attached();
  const first = `${begin}港口\x1b[6n`;
  await output(first);
  expect(bytes.mock.calls.map(([, b]) => utf8Decode(b))).toEqual([first]);
  expect(daemon.terminal(terminal).inputs.map(({ bytes }) => utf8Decode(bytes))).toEqual(["\x1b[1;5R"]);
  expect(frames()).toEqual([]);
  expect(terminals.snapshot(session)).toBeUndefined();
  expect(terminals.snapshot(session, "viewer")?.lines[0]).toBe("港口");
  await output(`天气${end}`);
  expect(frames()).toEqual([["港口天气"]]);
});

test("complete pictures survive adjacent frames, fragmented delimiters and a three-part redraw", async () => {
  const { output, frames, scheduler } = await attached();
  await output("普通");
  await output("输出");
  expect(frames()).toEqual([["普通"], ["普通输出"]]);
  await output(begin.slice(0, 5));
  await output(`${begin.slice(5) + clear}甲`);
  await output("乙");
  await output(`丙${end.slice(0, 4)}`);
  expect(frames()).toEqual([["普通"], ["普通输出"]]);
  await output(`${end.slice(4) + begin + clear}丁`);
  expect(frames().at(-1)).toEqual(["甲乙丙"]);
  await output(`戊${end}${begin}${clear}己${end}`);
  expect(frames().slice(2)).toEqual([["甲乙丙"], ["丁戊"], ["己"]]);
  expect(scheduler.pendingCount()).toBe(0);
});

test("a resize is immediate but its screen waits for the end of the paint", async () => {
  const { world, output, frames, daemon, terminal, terminals } = await attached();
  const resized = spyOn(world.bridge, "onTerminalResized");
  await output(`${begin}山`);
  daemon.emit({ type: "resize", terminal, cols: 92, rows: 26 });
  await terminals.settled(session);
  expect(resized).toHaveBeenCalledWith(session, 92, 26);
  expect(frames()).toEqual([]);
  await output(`河${end}`);
  expect(frames()).toEqual([["山河"]]);
  expect(terminals.snapshot(session)).toMatchObject({ cols: 92, rows: 26 });
});

test("a clear between frames in one write cannot erase the preceding complete picture", async () => {
  const { output, frames } = await attached();
  await output(`${begin}河口${end}${clear}${begin}山`);
  expect(frames()).toEqual([["河口"]]);
  await output(`谷${end}`);
  expect(frames()).toEqual([["河口"], ["山谷"]]);
});

test.each([0, 5])("a clear after a complete frame preserves it with %i bytes of the next opening marker", async (split) => {
  const { output, frames } = await attached();
  await output(`${begin}河口${end}${clear}${begin.slice(0, split)}`);
  expect(frames()).toEqual([["河口"], []]);
  await output(`${begin.slice(split)}山谷${end}${begin.slice(0, 3)}`);
  expect(frames()).toEqual([["河口"], [], ["山谷"]]);
});

test("a command that exits before attachment publishes an unterminated final frame", async () => {
  const tail = `${begin}最后一行`;
  const observed: string[] = [];
  const started = await beforeAttachExit(
    { ...size, session, run: "run", agent: "shell", program: "fake", args: [], env: {}, runsCommand: true },
    { ...size, terminal: "done", state: "finished", labels: {} },
    { exitCode: 0, tail: () => [tail] },
    {
      onOutput: (_, bytes) => observed.push(utf8Decode(bytes)),
      onSnapshot: (_, snapshot) => observed.push(snapshot.lines[0]!),
    },
  );
  expect(observed).toEqual([tail, "最后一行"]);
  expect(started.snapshot?.lines[0]).toBe("最后一行");
});

test("a missing delimiter has a fixed deadline, cancelled on completion and disposal", async () => {
  const { output, frames, scheduler, terminals } = await attached();
  await output(`${begin}旧${end}${begin}${clear}新`);
  await scheduler.advanceBy(TERMINAL_FRAME_TIMEOUT_MS - 1);
  await output("闻");
  expect(frames()).toEqual([["旧"]]);
  await scheduler.advanceBy(1);
  expect(frames()).toEqual([["旧"], ["新闻"]]);
  await output("稿");
  expect(frames().at(-1)).toEqual(["新闻稿"]);
  await output(`${end + begin + clear}后`);
  expect(scheduler.pendingCount()).toBe(1);
  terminals.close();
  expect(scheduler.pendingCount()).toBe(0);
});

test("a host repaint and a restart during a frame expose no partial snapshot", async () => {
  const { terminal, daemon, terminals, frames, output, scheduler } = await attached();
  await output(`${begin}江`);
  daemon.dropStreams();
  daemon.emit({ type: "restart" });
  await terminals.idle();
  expect(frames()).toEqual([]);
  terminals.detachAll();
  const [restored] = await terminals.reattachAll();
  expect(restored?.snapshot).toBeUndefined();
  expect(scheduler.pendingCount()).toBe(1);
  await output(`南${end}`);
  expect(frames()).toEqual([["江南"]]);
  expect(daemon.addressOf(session)).toBe(terminal);
  expect(scheduler.pendingCount()).toBe(0);
});

const composer = (rows: string[], draft = "") =>
  clear +
  [
    ...(rows.length ? ["• Queued follow-up inputs", ...rows.map((r) => `  ↳ ${r}`), "    ⇧← edit last queued message"] : []),
    `› ${draft}`,
    "  GPT-6 low · /path/to/repo",
    "  tab to queue message",
  ].join("\r\n");

async function working() {
  const { world, output } = await attached();
  const path = `${world.home}/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${session}.jsonl`;
  await world.hook(codex.id, { hook_event_name: "SessionStart", session_id: session, transcript_path: path, source: "startup" }, session);
  await world.append(path, { type: "event_msg", ordinal: 1, payload: { type: "task_started", turn_id: "turn" } });
  await world.output(session, "\x1b]7501;state=working:app=codex\x07");
  const client = await world.connect("phone");
  await client.subscribe(session);
  const prompt = (inputId: string, text: string) => client.call("session/prompt", { session, input_id: inputId, parts: [{ type: "text", text }] });
  const view = () => client.snapshot(session).inputs.map(({ id, state, position }) => [id, state, position]);
  await output(composer([]));
  return { world, output, client, prompt, view, path };
}

test("a split queue repaint keeps both rows editable and interrupt returns the verified pair in order", async () => {
  const { world, output, client, prompt, view } = await working();
  const a = "沿江步道从东边的码头经过图书馆和花园，最后到达西侧的观景台。".repeat(3).slice(0, 77);
  const b = "明天上午请记录公园的气温和风向，下午再到河边观察水面和云层的颜色。".slice(0, 32);
  await prompt("first", a);
  await output(composer([a]));
  await prompt("second", b);
  await output(composer([a], b));
  await output(begin + composer([a.slice(0, 39)], b));
  await output(composer([a.slice(0, 58), a.slice(0, 39)], b));
  expect(view()).toEqual([
    ["first", "queued", 1],
    ["second", "sending", undefined],
  ]);
  await output(composer([a, b]) + end);
  expect(view()).toEqual([
    ["first", "queued", 1],
    ["second", "queued", 2],
  ]);
  const id = client.send({ method: "session/interrupt", params: { session, idempotency_key: "stop" } });
  await world.settle();
  expect(world.typed(session)).toEndWith("\x1b");
  await output(begin + composer([], a.slice(0, 39)));
  await output(composer([], `${a}\r\n  ${b}`) + end);
  expect(world.typed(session)).toEndWith("\x15");
  await output(composer([]));
  expect(client.answers.get(id)).toMatchObject({
    ok: true,
    value: {
      returned: [
        { id: "first", returned: true },
        { id: "second", returned: true },
      ],
    },
  });
  expect(view()).toEqual([]);
});

test.each(["wrapped", "60-line"])("a partial recall cannot abort send_now before the verified %s draft", async (kind) => {
  const { world, output, client, prompt, view, path } = await working();
  const lines = Array.from({ length: 60 }, (_, n) => `第${n + 1}行，记录沿途可见的树木、花卉和溪流。`);
  const wrapped = "河畔的公园清晨有许多人散步，石桥边有一条通往植物园的小路。".repeat(3).slice(0, 80);
  const text = kind === "wrapped" ? wrapped : lines.join("\n");
  const preview = kind === "wrapped" ? `${wrapped.slice(0, 78)}\r\n    ${wrapped.slice(78)}` : `${lines[0]}…`;
  const verified = kind === "wrapped" ? composer([], `${wrapped.slice(0, 79)}\r\n  ${wrapped.slice(79)}`) : `${clear}› ${lines[42]}   ↑\r\n  ${lines.slice(43).join("\r\n  ")}`;
  await prompt("long", text);
  await output(composer([preview]));
  const id = client.send({ method: "input/send_now", params: { session, input_id: "long" } });
  await world.settle();
  expect(world.typed(session)).toEndWith("\x1b[1;2D");
  await output(begin + composer([], text.slice(0, kind === "wrapped" ? 51 : 10)));
  expect(client.answers.has(id)).toBe(false);
  await output(verified + end);
  expect(world.typed(session)).toEndWith("\r");
  expect(client.answers.get(id)).toMatchObject({ ok: true });
  await world.append(path, { type: "event_msg", ordinal: 2, payload: { type: "item_completed", turn_id: "turn", item: { type: "UserMessage", id: "m", content: [{ type: "text", text }] } } });
  expect(view()).toEqual([]);
  expect(client.snapshot(session).items.at(-1)?.body).toMatchObject({ type: "user_message", input_id: "long" });
});
