/**
 * Bridge rules that depend on what an adapter declares, checked with agents
 * derived from echo: record file paths checked with the session's own facts,
 * watched directories, and startup screens that would swallow input.
 */
import { describe, expect, test } from "bun:test";
import { type AgentDefinition, defineAgent, type InputFactories, MAX_HISTORY_DEPTH, pasteAndSubmit, pathWithin, refuse, sentAsMessage, sequence, type TranscriptSource } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { RESERVED_CURSOR, type TerminalSpec, Timeline } from "@agent-bridge/bridge";
import { type PendingInput, rawRecordText, type SessionPatch, type SessionSummary, type TerminalInfo, timestampFromMillis, utf8Encode } from "@agent-bridge/protocol";
import { type ScreenSnapshot, screenFromText } from "@agent-bridge/term";

import { echoScript, MemoryStore, World } from "../src/index.js";

const terminal = echo.forms.terminal!;

/** Echo with another record file source. */
function withTranscript(transcript: TranscriptSource): AgentDefinition {
  return defineAgent({ ...echo, forms: { terminal: { ...terminal, sources: { ...terminal.sources, transcript } } } });
}

const opened = (world: World) => world.notices.flatMap((n) => (n.kind === "session_opened" ? [n.session.id] : []));

test("interrupt requests survive an unknown turn update in the stored projection", async () => {
  const world = new World({ adapters: [echo] });
  const session = await echoScript.start(world);
  const writer = await world.connect("writer");
  await writer.subscribe(session);
  await echoScript.deliver!(world, session, "work");
  await world.output(session, "\x1b]7501;state=working\x07");
  const ext = { _test: { by: "peer" } };
  await writer.call("session/interrupt", { session, ext });
  const reader = await world.connect("reader");
  await reader.subscribe(session);
  const running = reader.snapshot(session).turns.at(-1)!;
  expect(running).toMatchObject({ status: "running", interrupt: { at: expect.any(String), ext } });
  const snapshot = reader.snapshot(session);
  const timeline = new Timeline(snapshot.session, snapshot.cursor.epoch, 0, { maxItemText: 1000, replayMax: 0, inputRetention: 10 });
  for (const event of await world.store.readEvents(session, snapshot.cursor.epoch)) timeline.replay(event);
  const { interrupt: _request, ...decoded } = running;
  const end = { type: "turn_updated" as const, turn: { ...decoded, status: "unknown", ended_at: running.started_at } };
  expect(timeline.append(end, end)?.writes).toContainEqual({ kind: "turn", turn: { ...end.turn, interrupt: running.interrupt } });
});

test("the session and its summary keep a terminate request until the session resumes", async () => {
  const world = new World({ adapters: [echo], config: { lifecycle: { agents: [{ id: "echo" }] } } });
  const session = await echoScript.start(world);
  const writer = await world.connect("writer");
  await writer.subscribe(session);
  await echoScript.deliver!(world, session, "work");
  const { interaction } = await echoScript.permission!(world, session, "work");
  const ext = { _test: { by: "operator" } };
  await writer.call("session/close", { session, mode: "terminate", ext });
  await world.bridge.closeSession(session);
  await world.settle();
  expect(writer.snapshot(session).session).toMatchObject({ close: { ext }, state: { presence: "exited" } });
  expect(writer.snapshot(session).interactions.find((card) => card.id === interaction)?.resolution).toMatchObject({ outcome: "cancelled", cancel_reason: "session_closed" });
  expect(await writer.call("sessions/list", {})).toMatchObject({ sessions: [{ id: session, close: { ext } }] });

  await writer.call("session/resume", { session, idempotency_key: "resume" });
  const resumed = writer.snapshot(session).session;
  expect(resumed.state.presence).toBe("live");
  expect(resumed).not.toHaveProperty("close");
  const listed = (await writer.call("sessions/list", {})) as { sessions: SessionSummary[] };
  expect(listed.sessions.map((entry) => entry.id)).toEqual([session]);
  expect(listed.sessions[0]).not.toHaveProperty("close");
});

test("the session and its summary keep how the last run ended until the session resumes", async () => {
  const world = new World({ adapters: [echo], config: { lifecycle: { agents: [{ id: "echo", command: true }] } } });
  const session = await echoScript.start(world);
  const writer = await world.connect("writer");
  await writer.subscribe(session);
  const exit = { code: 3, last_line: "2 tests failed" };
  await world.bridge.closeSession(session, "exit:3", exit);
  await world.settle();
  expect(writer.snapshot(session).session).toMatchObject({ exit, state: { presence: "exited" } });
  expect(await writer.call("sessions/list", {})).toMatchObject({ sessions: [{ id: session, exit }] });
  // Nobody may see the session exited without knowing how: both come in one event.
  const events = await world.store.readEvents(session, writer.snapshot(session).cursor.epoch);
  const patches = events.map(({ event }) => (event as { readonly patch?: SessionPatch }).patch);
  expect(patches.filter((patch) => patch?.state?.presence === "exited")).toMatchObject([{ exit }]);

  await writer.call("session/resume", { session, idempotency_key: "resume" });
  expect(writer.snapshot(session).session).not.toHaveProperty("exit");
  const listed = (await writer.call("sessions/list", {})) as { sessions: SessionSummary[] };
  expect(listed.sessions[0]).not.toHaveProperty("exit");
});

test("resume uses the last successful mode, merges explicit options and never fills an unknown mode from the host", async () => {
  const mode = { id: "mode", category: "mode", label: "Permissions", value: "allow", value_source: "launch", settable: true };
  let fail = false;
  const world = new World({
    adapters: [echo],
    config: { lifecycle: { agents: [{ id: "echo", version: "1.0.0", config: [mode] }] } },
    launch: () => ({ ok: !fail, terminal: { writable: true, cols: 80, rows: 24 } }),
  });
  const client = await world.connect("writer");
  await client.call("session/create", { agent: "echo", idempotency_key: "create" });
  const session = world.launches[0]!.session;
  await world.bridge.sessionFacts(session, { native_id: "native" });
  const exit = async () => {
    await world.bridge.closeSession(session, "exited");
    await world.settle();
  };
  await exit();
  await client.call("session/resume", { session, idempotency_key: "unknown" });
  expect(world.launches.at(-1)?.request.config).toBeUndefined();
  await exit();
  await client.call("session/resume", { session, idempotency_key: "manual", config: { mode: "ask" } });
  await exit();
  fail = true;
  expect(await client.fails("session/resume", { session, idempotency_key: "failed", config: { mode: "allow" } })).toBe("launch_failed");
  fail = false;
  const restarted = world.restart();
  await restarted.open({ id: session, agent: "echo", agent_version: "1.0.0" });
  const reader = await restarted.connect("reader");
  await reader.call("session/resume", { session, idempotency_key: "model", config: { model: "m", effort: "high" } });
  expect(restarted.launches.at(-1)?.request.config).toEqual({ mode: "ask", model: "m", effort: "high" });
});

test("without a terminal log nothing of the terminal is stored, clients see it as before, and a log turned on again goes on after what is stored", async () => {
  const before = new World({ adapters: [echo] });
  const session = await echoScript.start(before);
  await echoScript.deliver!(before, session, "logged");
  await before.output(session, "logged\r\n");
  const logged = await before.store.readTerm(session);
  const records = (await before.store.head(session)).raw_seq;
  expect(logged.length).toBeGreaterThan(0);
  const { terminal } = before.specs.get(session)!;
  const { run } = before.bridge.engine.session(session)!;
  const spec = { id: session, agent: "echo", agent_version: "1.0.0", terminal: terminal!, reattach: { run: run!.id } };

  const world = before.restart({ config: { terminal_log: false } });
  await world.open(spec);
  const client = await world.connect("phone");
  const attached = (await client.call("session/subscribe", { session, terminal: true })) as { terminal?: TerminalInfo };
  await world.output(session, "not logged\r\n");
  await world.bridge.onTerminalResized(session, 100, 30);
  await echoScript.deliver!(world, session, "still recorded");
  expect(client.terminal.get(attached.terminal!.channel)).toContain("not logged");
  expect(await world.store.readTerm(session)).toEqual(logged);
  const recorded = await world.store.readRaw(session, { from: records + 1 });
  expect(recorded.length).toBeGreaterThan(0);
  expect(recorded.filter((record) => record.term_seq !== undefined)).toEqual([]);

  const again = world.restart({ config: { terminal_log: true } });
  await again.open(spec);
  await again.output(session, "logged again\r\n");
  const seqs = (await again.store.readTerm(session)).map((entry) => entry.seq);
  expect(seqs).toEqual([...logged.map((entry) => entry.seq), logged.at(-1)!.seq + 1]);
  expect([...world.errors(), ...again.errors()]).toEqual([]);
});

describe("record file paths in hooks", () => {
  // Echo keeping its records under a configuration directory of its own, which the product passes as a fact.
  const agent = withTranscript({ roots: ({ home, env }) => [env.facts?.echo_home !== undefined ? `${env.facts.echo_home}/sessions` : `${home}/.echo/sessions`] });
  const own = "/path/to/echo-home";

  test("are checked with the facts of the session the hook belongs to, after routing it", async () => {
    const world = new World({ adapters: [agent] });
    const id = "00000000-0000-7000-8000-000000000001";
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: "n-1", facts: { echo_home: own }, terminal: { writable: true, cols: 80, rows: 24 } });
    const path = `${own}/sessions/n-1.jsonl`;
    world.files.set(path, new TextEncoder().encode('{"type":"agent","id":"m1","text":"hello"}\n'));
    const answer = await world.hook("echo", { event: "SessionStart", session_id: "n-1", transcript_path: path }, id);
    expect(answer.status).toBe(200);
    expect(world.diagnostics()).not.toContain("transcript_path_rejected");
    expect((await world.store.readRaw(id)).filter((r) => r.channel === "transcript").map((r) => r.file?.path)).toEqual([path]);
    // The default directory is not this session's.
    const elsewhere = await world.hook("echo", { event: "SessionStart", session_id: "n-1", transcript_path: `${world.home}/.echo/sessions/n-1.jsonl` }, id);
    expect(elsewhere.status).toBe(403);
  });

  test("of a hook from no known session are checked with the default directories", async () => {
    const world = new World({ adapters: [agent] });
    const refused = await world.hook("echo", { event: "SessionStart", session_id: "x-1", transcript_path: `${own}/sessions/x-1.jsonl` });
    expect(refused.status).toBe(403);
    expect(opened(world)).toEqual([]);
    const taken = await world.hook("echo", { event: "SessionStart", session_id: "x-2", transcript_path: `${world.home}/.echo/sessions/x-2.jsonl` });
    expect(taken.status).toBe(200);
    expect(opened(world).length).toBe(1);
  });
});

describe("reattaching the same run", () => {
  test("uses the recorded agent version when reopening a still-running terminal without a version", async () => {
    const first = new World({ adapters: [echo] });
    const id = "00000000-0000-7000-8000-000000000014";
    const term = { writable: true, cols: 80, rows: 24, screen: true };
    await first.open({ id, agent: "echo", agent_version: "1.0.0", terminal: term, run: "existing-run" });
    const next = new World({ adapters: [echo] }, first.store);
    await next.open({ id, agent: "echo", terminal: term, reattach: { run: "existing-run" } });
    const reopened = next.notices.find((notice) => notice.kind === "session_opened")?.session;
    expect(reopened?.agent.version).toBe("1.0.0");
    expect(reopened?.capabilities["session.prompt@1"]).toBeDefined();
    expect(reopened?.run?.id).toBe("existing-run");

    const different = new World({ adapters: [echo] }, next.store);
    await different.open({ id, agent: "echo", terminal: term, reattach: { run: "different-run" } });
    const otherRun = different.notices.find((notice) => notice.kind === "session_opened")?.session;
    expect(otherRun?.capabilities["session.prompt@1"]).toBeUndefined();
  });
});

describe("watched directories", () => {
  const root = "/path/to/user/.echo/sessions";
  let later: string | undefined;
  // Sub-agent files next to the main file, and a directory that only shows up later (a new date directory).
  const agent = withTranscript({
    roots: () => [root],
    accepts: (path) => path.endsWith(".jsonl") && pathWithin(path, [root]),
    watch: (main) => [`${main.replace(/\.jsonl$/, "")}/subagents`, ...(later === undefined ? [] : [later])],
  });
  const line = (text: string) => new TextEncoder().encode(`${JSON.stringify({ type: "agent", id: text, text })}\n`);

  test("overlapping changes schedule one more listing per directory, even if a listing fails", async () => {
    const dirs = [`${root}/a`, `${root}/b`];
    const world = new World({ adapters: [withTranscript({ roots: () => [root], watch: () => dirs })] });
    const path = `${root}/main.jsonl`;
    await world.open({ id: "00000000-0000-7000-8000-000000000004", agent: "echo", transcript_path: path });
    const { engine } = world.bridge;
    const changed = () => engine.handle({ type: "file_changed", path, now_ms: world.now }).filter((o) => o.type === "list_dir");
    const first = changed();
    expect(first.map((o) => o.path)).toEqual(dirs);
    expect(changed()).toEqual([]);
    expect(changed()).toEqual([]);
    const second = first.flatMap(({ request, path }) => engine.handle({ type: "dir_list_failed", request, path, reason: "missing", now_ms: world.now })).filter((o) => o.type === "list_dir");
    expect(second.map((o) => o.path)).toEqual(dirs);
    for (const { request, path } of second) {
      expect(engine.handle({ type: "dir_listed", request, path, entries: [], now_ms: world.now })).toEqual([]);
    }
    expect(changed().map((o) => o.path)).toEqual(dirs);
  });

  test("files that appear are followed with their own cursors; what was there at the first listing and what accepts refuses are not", async () => {
    later = undefined;
    const world = new World({ adapters: [agent] });
    const id = "00000000-0000-7000-8000-000000000002";
    const main = `${root}/n-2.jsonl`;
    const subagents = `${root}/n-2/subagents`;
    world.files.set(`${subagents}/before.jsonl`, line("before"));
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: "n-2", terminal: { writable: true, cols: 80, rows: 24 } });
    await world.hook("echo", { event: "SessionStart", session_id: "n-2", transcript_path: main }, id);
    world.files.set(`${subagents}/a1.jsonl`, line("one"));
    world.files.set(`${subagents}/notes.txt`, line("not a record file"));
    await world.hook("echo", { event: "UserPromptSubmit", session_id: "n-2", prompt: "go" }, id);
    await world.append(`${subagents}/a1.jsonl`, { type: "agent", id: "two", text: "two" });
    // A directory named later (a new day): what it holds is new.
    later = `${root}/next-day`;
    world.files.set(`${later}/seg-2.jsonl`, line("segment"));
    await world.hook("echo", { event: "Stop", session_id: "n-2" }, id);
    const records = (await world.store.readRaw(id)).filter((r) => r.channel === "transcript" && r.label === "watch");
    expect(records.map((r) => [r.file?.path, r.file?.offset])).toEqual([
      [`${subagents}/a1.jsonl`, 0],
      [`${subagents}/a1.jsonl`, line("one").length],
      [`${later}/seg-2.jsonl`, 0],
    ]);
    const files = Object.keys((await world.store.head(id)).cursors).filter((path) => !path.startsWith(RESERVED_CURSOR));
    expect(files.sort()).toEqual([`${later}/seg-2.jsonl`, `${subagents}/a1.jsonl`].sort());
    // After a restart the files are followed again from their cursors, in the same role.
    const second = new World({ adapters: [agent] }, world.store);
    for (const [path, bytes] of world.files) second.files.set(path, bytes);
    await second.open({ id, agent: "echo", agent_version: "1.0.0", native_id: "n-2", terminal: { writable: true, cols: 80, rows: 24 }, reattach: { run: "run-1" } });
    await second.append(`${subagents}/a1.jsonl`, { type: "agent", id: "three", text: "three" });
    const last = (await second.store.readRaw(id)).at(-1)!;
    expect([last.label, last.file?.path]).toEqual(["watch", `${subagents}/a1.jsonl`]);
  });

  test("in a directory shared with other sessions, only the files that belong to this one are followed", async () => {
    const shared = `${root}/day`;
    const sharing = withTranscript({
      roots: () => [root],
      watch: () => [shared],
      // Files of a session share the native id before the first `_`.
      belongs: (main, path) => path.slice(path.lastIndexOf("/") + 1).split(/[_.]/)[0] === main.slice(main.lastIndexOf("/") + 1).split(/[_.]/)[0],
    });
    const world = new World({ adapters: [sharing] });
    const id = "00000000-0000-7000-8000-000000000003";
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: "n-3", terminal: { writable: true, cols: 80, rows: 24 } });
    await world.hook("echo", { event: "SessionStart", session_id: "n-3", transcript_path: `${shared}/n-3.jsonl` }, id);
    world.files.set(`${shared}/n-3_seg2.jsonl`, line("mine"));
    world.files.set(`${shared}/n-4.jsonl`, line("another session"));
    await world.hook("echo", { event: "Stop", session_id: "n-3" }, id);
    const followed = (await world.store.readRaw(id)).filter((r) => r.label === "watch").map((r) => r.file?.path);
    expect(followed).toEqual([`${shared}/n-3_seg2.jsonl`]);
  });
});

describe("terminal output during launch", () => {
  const term = { writable: true, cols: 80, rows: 24, screen: true };
  const ready = screenFromText(80, 24, "> ");
  const paste = "\x1b[?2004h";
  const probe = "\x1b]7501;?\x07";
  const working = "\x1b]7501;state=working\x07";
  const idle = "\x1b]7501;state=idle\x07";
  const first = { input_id: "first", parts: [{ type: "text" as const, text: "hello" }] };
  const previous = { id: "00000000-0000-7000-8000-000000000015", agent: "echo", agent_version: "1.0.0", native_id: "native", terminal: term };

  // The driver handles each callback synchronously, before its launcher promise resolves.
  function duringLaunch(launch: (output: (text: string) => void, screen: (snapshot: ScreenSnapshot) => void) => { ok: boolean; terminal?: TerminalSpec }): World {
    const world: World = new World({
      adapters: [echo],
      config: { lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] }, terminal_replay_bytes: 1 },
      launch: (session) =>
        launch(
          (text) => void world.bridge.onTerminalOutput(session, utf8Encode(text)),
          (snapshot) => void world.bridge.onScreen(session, snapshot),
        ),
    });
    return world;
  }

  for (const { order, before, after, earlyScreen } of [
    { order: "early paint", before: paste, earlyScreen: true },
    { order: "early bytes", before: paste },
    { order: "split mode", before: "\x1b[?20", after: "04h" },
    { order: "late paint", after: paste },
  ]) {
    test(`${order} sends the first prompt once after the terminal opens`, async () => {
      const world = duringLaunch((output, screen) => {
        if (before) output(before);
        if (earlyScreen) screen(ready);
        return { ok: true, terminal: term };
      });
      const steps: string[] = [];
      world.bridge.onInput((input) => {
        if (input.type === "launch_result") steps.push(input.type);
      });
      world.bridge.onOutput((output) => {
        if (output.type === "terminal_write") steps.push(output.type);
      });
      const client = await world.connect("writer");
      await client.call("session/create", { agent: "echo", idempotency_key: "create", first_input: first });
      const session = world.launches[0]!.session;
      if (after) await world.output(session, after);
      if (!earlyScreen) {
        expect(world.typed(session)).toBe("");
        await world.screen(session, ready);
      }
      expect(world.typed(session)).toBe("\x1b[200~hello\x1b[201~\r");
      expect(steps).toEqual(["launch_result", "terminal_write", "terminal_write"]);
      expect(world.errors()).toEqual([]);
      const output = (await world.store.readTerm(session)).filter((entry) => entry.kind === "output");
      expect(output.map((entry) => entry.bytes)).toEqual([before, after].flatMap((text) => (text ? [utf8Encode(text)] : [])));
      expect((await world.store.readRaw(session)).filter((record) => record.channel === "screen").map((record) => record.term_seq)).toEqual([output.at(-1)!.seq]);
    });
  }

  test("the latest startup screen and modes govern the first write", async () => {
    let advance: Promise<void> | undefined;
    const world: World = duringLaunch((output, screen) => {
      screen(ready);
      output("first paint");
      screen(screenFromText(80, 24, "> draft"));
      output(paste);
      advance = world.advance(50);
      return { ok: true, terminal: term };
    });
    const client = await world.connect("writer");
    const observed = world.now;
    await client.call("session/create", { agent: "echo", idempotency_key: "create", first_input: first });
    await advance;
    expect(world.now).toBe(observed + 50);
    const session = world.launches[0]!.session;
    expect(world.bridge.engine.status(session)?.input_draft).toBe(true);
    const screens = (await world.store.readRaw(session)).filter((record) => record.channel === "screen");
    expect(screens.at(-1)).toMatchObject({ term_seq: 1, observed_at: timestampFromMillis(observed) });
    expect(world.typed(session)).toBe("");
    await world.screen(session, ready);
    expect(world.typed(session)).toBe("\x1b[200~hello\x1b[201~\r");
    expect(world.errors()).toEqual([]);
  });

  test("resume keeps attached clients and honors early busy output beyond the replay window", async () => {
    const world = duringLaunch((output, screen) => {
      output(paste);
      output(probe + working);
      screen(ready);
      return { ok: true, terminal: term };
    });
    const session = await world.open(previous);
    const client = await world.connect("writer");
    const { channel } = (await client.call("terminal/attach", { session })) as { channel: number };
    const picture = client.terminal.get(channel)!;
    await world.bridge.closeSession(session);
    await client.call("session/resume", { session, idempotency_key: "resume", first_input: first });
    expect(client.terminal.get(channel)).toBe(picture + paste + probe + working);
    expect(world.typed(session)).toBe(probe);
    await world.output(session, idle);
    expect(world.typed(session)).toBe(`${probe}\x1b[200~hello\x1b[201~\r`);
    expect(world.errors()).toEqual([]);
  });

  for (const { name, busy, priorHook } of [
    { name: "waits for idle when both processes report working", busy: true },
    { name: "accepts a ready prompt after a busy exit without a new working report", busy: false },
    { name: "honors working and idle when a previous hook silences the decoder's OSC updates", busy: true, priorHook: true },
  ]) {
    test(`resume ${name}`, async () => {
      const world = duringLaunch((output, screen) => {
        if (busy) output(working);
        screen(ready);
        return { ok: true, terminal: term };
      });
      const client = await world.connect("writer");
      const session = await world.open(previous);
      if (priorHook) await world.hook("echo", { event: "SessionStart", session_id: previous.native_id }, session);
      else {
        await world.output(session, working);
        expect(world.bridge.engine.session(session)?.state.activity).toBe("working");
      }
      await world.bridge.closeSession(session);
      await client.call("session/resume", { session, idempotency_key: "resume", first_input: first });
      expect(world.typed(session)).toBe(busy ? "" : "hello\r");
      expect(world.bridge.engine.session(session)?.state.activity).toBe(busy ? "working" : "unknown");
      expect(world.bridge.engine.session(session)?.state.evidence).toBe(busy ? "osc" : undefined);
      await world.output(session, idle);
      expect(world.typed(session)).toBe("hello\r");
      expect(world.errors()).toEqual([]);
    });
  }

  test("a turn started by an early hook holds the first input without OSC", async () => {
    const world: World = duringLaunch((_, screen) => {
      void world.hookLater("echo", { event: "UserPromptSubmit", session_id: previous.native_id, prompt: "active" }, previous.id);
      screen(ready);
      return { ok: true, terminal: term };
    });
    const client = await world.connect("writer");
    const session = await world.open(previous);
    await world.bridge.closeSession(session);
    await client.call("session/resume", { session, idempotency_key: "resume", first_input: first });
    expect(world.typed(session)).toBe("");
    expect(world.bridge.engine.session(session)?.state).toMatchObject({ activity: "working", evidence: "hook", turn: expect.any(String) });
    await world.hook("echo", { event: "Stop", session_id: previous.native_id }, session);
    expect(world.typed(session)).toBe("hello\r");
    expect(world.errors()).toEqual([]);
  });

  test("an idle report after a repeated working report cannot end a hook's turn", async () => {
    const world = duringLaunch((output, screen) => {
      output(working);
      screen(ready);
      return { ok: true, terminal: term };
    });
    const client = await world.connect("writer");
    const session = await world.open(previous);
    await world.output(session, working);
    await world.bridge.closeSession(session);
    await client.call("session/resume", { session, idempotency_key: "resume", first_input: first });
    await world.hook("echo", { event: "UserPromptSubmit", session_id: previous.native_id, prompt: "active" }, session);
    await world.output(session, idle);
    expect(world.typed(session)).toBe("");
    expect(world.bridge.engine.session(session)?.state).toMatchObject({ activity: "working", evidence: "hook", turn: expect.any(String) });
    await world.hook("echo", { event: "Stop", session_id: previous.native_id }, session);
    expect(world.typed(session)).toBe("hello\r");
    expect(world.errors()).toEqual([]);
  });

  test("a read-only terminal leaves an early probe unanswered", async () => {
    const world = duringLaunch((output) => {
      output(probe);
      return { ok: true, terminal: { ...term, writable: false } };
    });
    const client = await world.connect("writer");
    await client.call("session/create", { agent: "echo", idempotency_key: "create" });
    expect(world.typed(world.launches[0]!.session)).toBe("");
    expect(world.errors()).toEqual([]);
  });

  test("resume starts with a fresh terminal after an exited run and a failed launch", async () => {
    let fail = true;
    const world = duringLaunch((output, screen) => {
      if (!fail) return { ok: true, terminal: term };
      output(paste + probe);
      screen(ready);
      return { ok: false };
    });
    const client = await world.connect("writer");
    const session = await world.open(previous);
    await world.output(session, paste);
    await world.screen(session, screenFromText(80, 24, "> previous draft"));
    await world.bridge.closeSession(session);
    expect(await client.fails("session/resume", { session, idempotency_key: "failed", first_input: first })).toBe("launch_failed");
    expect(world.typed(session)).toBe("");
    fail = false;
    await client.call("session/resume", { session, idempotency_key: "resume", first_input: { ...first, input_id: "second" } });
    expect(world.typed(session)).toBe("");
    const { channel } = (await client.call("terminal/attach", { session })) as { channel: number };
    expect(client.terminal.get(channel)).not.toContain("previous draft");
    expect(world.bridge.engine.status(session)?.input_draft).toBeUndefined();
    await world.screen(session, ready);
    expect(world.typed(session)).toBe("hello\r");
    expect(world.errors()).toEqual([]);
  });

  test("a launch without a terminal discards its screen and leaves no writable endpoint", async () => {
    const world = duringLaunch((output, screen) => {
      output(paste + probe);
      screen(ready);
      return { ok: true };
    });
    const session = await world.open(previous);
    const client = await world.connect("writer");
    await world.bridge.closeSession(session);
    await client.call("session/resume", { session, idempotency_key: "resume", first_input: first });
    expect(world.typed(session)).toBe("");
    expect(world.bridge.engine.status(session)?.input_draft).toBeUndefined();
    expect(world.errors()).toEqual([]);
    await world.output(session, "unowned");
    await world.screen(session, ready);
    expect(world.errors()).toEqual(["no_terminal", "no_terminal"]);
  });
});

describe("startup screens", () => {
  // Echo with a folder trust screen at startup that swallows input.
  const agent = defineAgent({
    ...echo,
    forms: {
      terminal: {
        ...terminal,
        sources: {
          ...terminal.sources,
          screen: {
            rules: "trust-1",
            parser: () => ({
              parse: (screen) =>
                screen.lines.some((l) => l.includes("Trust this folder?"))
                  ? { blocker: { kind: "trust", text: "Trust this folder?" }, input: { ready: false } }
                  : { input: { ready: true, empty: true } },
            }),
          },
        },
      },
    },
  });

  test("a dialog appearing while a paste waits for the composer aborts before typing", () => {
    const typing = pasteAndSubmit("hello", { readyTimeoutMs: 1000 });
    const obs = { now_ms: 0, timed_out: false, cancelled: false };
    expect(typing.step(obs).type).toBe("wait");
    expect(typing.step({ ...obs, screen_state: { blocker: { kind: "trust", text: "Trust this folder?" }, input: { ready: false } } })).toMatchObject({
      type: "abort",
      abort: { reason: "dialog_open" },
    });
  });

  test("a startup blocker holds prompts until the composer clears, then releases them in order", async () => {
    const world = new World({ adapters: [agent] });
    const id = "00000000-0000-7000-8000-000000000003";
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: "n-3", terminal: { writable: true, cols: 80, rows: 24, screen: true } });
    await world.hook("echo", { event: "SessionStart", session_id: "n-3" }, id);
    await world.screen(id, screenFromText(80, 24, "Trust this folder?\n1. Yes  2. No"));
    const phone = await world.connect("phone");
    await phone.subscribe(id);
    const typed = world.typed(id);
    await phone.call("session/prompt", { session: id, input_id: "in-1", parts: [{ type: "text", text: "hello" }] });
    const input = (inputId: string) =>
      world.notices
        .flatMap((n) => (n.kind === "event" && n.event.type === "input_updated" ? [(n.event as { input: PendingInput }).input] : []))
        .filter((i) => i.id === inputId)
        .at(-1);
    expect(input("in-1")?.state).toBe("queued");
    await phone.call("session/prompt", { session: id, input_id: "in-2", parts: [{ type: "text", text: "hello again" }] });
    expect(input("in-2")?.state).toBe("queued");
    expect(world.typed(id)).toBe(typed);
    await world.screen(id, screenFromText(80, 24, "> "));
    expect(world.typed(id)).toContain("hello");
    expect(world.typed(id)).not.toContain("hello again");
    await world.hook("echo", { event: "UserPromptSubmit", session_id: "n-3", prompt: "hello" }, id);
    expect(input("in-1")?.state).toBe("delivered");
    await world.hook("echo", { event: "Stop", session_id: "n-3" }, id);
    expect(world.typed(id)).toContain("hello again");
  });
});

describe("an answer that sends a message of its own", () => {
  // Echo answering a question by typing the answer as a message after it, as feedback on a rejected plan is sent.
  const agent = defineAgent({
    ...echo,
    forms: { terminal: { ...terminal, input: { ...terminal.input, respond: () => sequence(pasteAndSubmit("about the second one"), sentAsMessage("about the second one")) } } },
  });

  test("is stored with the answer (`answered` with `text`), so the decoder can tell the message is the client's", async () => {
    const world = new World({ adapters: [agent] });
    const id = await echoScript.start(world);
    const phone = await world.connect("phone");
    await phone.subscribe(id);
    await echoScript.deliver!(world, id, "pick one");
    await echoScript.question!(world, id, "q-1");
    const shown = phone.snapshot(id).interactions.find((i) => i.id === "q-1")!;
    await phone.call("interaction/respond", { session: id, interaction: "q-1", occurrence: shown.occurrence, answers: [{ question: "q1", options: ["b"] }] });
    expect(world.typed(id)).toContain("about the second one");
    const answers = (await world.store.readRaw(id))
      .filter((r) => r.channel === "input" && r.label === "respond")
      .map((r) => JSON.parse(rawRecordText(r) ?? "{}") as { action?: string; text?: string });
    expect(answers.filter((a) => a.action === "answered").map((a) => a.text)).toEqual(["about the second one"]);
    // The steps that typed it carry no text: only the answer says what it sent.
    expect(answers.filter((a) => a.action !== "answered").every((a) => a.text === undefined)).toBe(true);
  });
});

describe("a fork's runs ahead of the queue (D54, D68)", () => {
  /** Echo with other step machines. */
  const withInput = (input: Partial<InputFactories>) => defineAgent({ ...echo, forms: { terminal: { ...terminal, input: { ...terminal.input, ...input } } } });
  const said = (world: World) => world.notices.flatMap((n) => (n.kind === "diagnostic" && n.diagnostic.code === "step_aborted" ? [n.diagnostic.message] : []));
  const inputOf = (world: World, id: string) =>
    world.notices
      .flatMap((n) => (n.kind === "event" && n.event.type === "input_updated" ? [(n.event as { input: PendingInput }).input] : []))
      .filter((i) => i.id === id)
      .at(-1);
  /** A session with two turns, and a fork of it with a first input. */
  async function forked(world: World, at?: "first") {
    const session = await echoScript.start(world);
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    for (const n of [1, 2]) {
      await echoScript.deliver!(world, session, `q${n}`);
      await echoScript.reply!(world, session, `a${n}`);
      await echoScript.endTurn!(world, session);
    }
    const turn = at === "first" ? phone.snapshot(session).turns[0]!.id : undefined;
    const preview = (await phone.call("session/fork", { session, ...(turn ? { at: turn } : {}), preview: true })) as { token: string };
    const fork = (await phone.call("session/fork", { session, token: preview.token, idempotency_key: "f", first_input: { input_id: "again", parts: [{ type: "text", text: "once more" }] } })) as {
      session: { id: string };
    };
    return { session, id: fork.session.id };
  }
  const forkRecords = async (world: World, id: string) =>
    (await world.store.readRaw(id)).filter((r) => r.channel === "input" && r.label === "fork").map((r) => JSON.parse(rawRecordText(r) ?? "{}") as { action?: string; from?: string });

  test("a fork inside the agent's UI runs once the new agent is free, before the first input; done says where it came from", async () => {
    const world = new World({ adapters: [withInput({ fork: () => pasteAndSubmit("/fork") })] });
    const { session, id } = await forked(world);
    expect(world.typed(id)).toBe("");
    await echoScript.ready!(world, id);
    const typed = world.typed(id);
    expect([typed.indexOf("/fork") >= 0, typed.indexOf("once more") > typed.indexOf("/fork")]).toEqual([true, true]);
    expect((await forkRecords(world, id)).filter((r) => r.action === "done")).toEqual([{ kind: "fork", action: "done", from: `n-${session}` } as never]);
  });

  test("a fork inside the agent's UI that gives up: the first input is not sent, and a diagnostic says why", async () => {
    const world = new World({ adapters: [withInput({ fork: () => refuse("timed_out", "no confirmation") })] });
    const { id } = await forked(world);
    await echoScript.ready!(world, id);
    expect(world.typed(id)).not.toContain("once more");
    expect([inputOf(world, "again")?.state, inputOf(world, "again")?.error?.message]).toEqual(["failed", "the agent did not fork"]);
    expect(said(world)).toEqual(["fork: timed_out (no confirmation)"]);
    expect(await forkRecords(world, id)).toEqual([]);
  });

  test("a fork from an earlier turn whose rewind gives up: the first input fails, and a diagnostic says why", async () => {
    const world = new World({ adapters: [withInput({ rewind: () => refuse("dialog_gone", "the picker closed") })] });
    const { id } = await forked(world, "first");
    await echoScript.ready!(world, id);
    expect([inputOf(world, "again")?.state, inputOf(world, "again")?.error?.message]).toEqual(["failed", "the fork did not go back to its turn"]);
    expect(said(world)).toEqual(["fork rewind: dialog_gone (the picker closed)"]);
    expect((await world.store.readRaw(id)).some((r) => r.channel === "input" && r.label === "rewind" && (rawRecordText(r) ?? "").includes('"done"'))).toBe(false);
  });
});

describe("the session list", () => {
  /** A store that records which summaries the bridge writes. */
  class CountingStore extends MemoryStore {
    readonly puts: string[] = [];
    override putSummary(summary: SessionSummary): Promise<void> {
      this.puts.push(summary.id);
      return super.putSummary(summary);
    }
  }

  test("sessions/list first writes the summaries that changed within the 250 ms window, and only those", async () => {
    const store = new CountingStore();
    const world = new World({ adapters: [echo] }, store);
    const a = "00000000-0000-7000-8000-00000000000a";
    const b = "00000000-0000-7000-8000-00000000000b";
    for (const [id, native] of [
      [a, "n-a"],
      [b, "n-b"],
    ] as const) {
      await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: native, terminal: { writable: true, cols: 80, rows: 24 } });
      await world.hook("echo", { event: "SessionStart", session_id: native }, id);
    }
    // The summaries are written; a while later the window is over.
    await world.advance(1_000);
    await world.advance(300);
    store.puts.length = 0;
    // A turn starts and ends at once: the first change is written, the second waits for the window.
    await world.hook("echo", { event: "UserPromptSubmit", session_id: "n-a", prompt: "go" }, a);
    await world.hook("echo", { event: "Stop", session_id: "n-a" }, a);
    expect(store.puts).toEqual([a]);
    const phone = await world.connect("phone");
    const listed = (await phone.call("sessions/list", {})) as unknown as { sessions: SessionSummary[] };
    expect(store.puts).toEqual([a, a]);
    expect(listed.sessions.find((s) => s.id === a)?.state.activity).toBe("idle");
    // Nothing changed since: listing again writes nothing.
    await phone.call("sessions/list", {});
    expect(store.puts).toEqual([a, a]);
  });
});

describe("importing history kept in directories", () => {
  // Echo keeping its sessions in nested directories: every name without a dot is a directory.
  const agent = defineAgent({
    ...echo,
    forms: {
      terminal: {
        ...terminal,
        history: { ...terminal.history!, classify: (path) => (path.endsWith(".jsonl") ? "session" : /\/[^/.]+$/.test(path) ? "directory" : "other") },
      },
    },
  });
  const header = (id: string) => new TextEncoder().encode(`{"type":"session","id":"${id}","created_at":"2026-12-01T00:00:00.000Z"}\n`);

  test("directories are listed in turn, down to MAX_HISTORY_DEPTH below a root", async () => {
    const world = new World({ adapters: [agent], config: { import: { agents: ["echo"] } } });
    const root = `${world.home}/.echo/sessions`;
    let dir = root;
    // A session at every level from 0 to 6 below the root.
    for (let level = 0; level <= 6; level++) {
      world.files.set(`${dir}/s${level}.jsonl`, header(`s${level}`));
      dir = `${dir}/d${level + 1}`;
    }
    const phone = await world.connect("phone");
    const result = (await phone.call("sessions/import", {})) as { imported: number };
    // Levels 0 to MAX_HISTORY_DEPTH are listed; the ones below are not.
    expect(result.imported).toBe(MAX_HISTORY_DEPTH + 1);
  });
});

describe("separate image and file attachment limits", () => {
  test("a large normal file passes when only image_max_bytes is set, and is typed as a bare path when references.attachment returns path", async () => {
    const agent = defineAgent({
      ...echo,
      capabilities: {
        ...echo.capabilities,
        "input.attachments@1": {
          requires: ["terminal.write", "input:prompt"],
          params: { images: true, files: true, image_formats: ["image/png", "image/jpeg"], image_max_bytes: 1024, max_count: 4 },
        },
      },
      forms: {
        terminal: {
          ...terminal,
          references: { attachment: (path) => path },
        },
      },
    });
    const world = new World({ adapters: [agent] });
    const session = await echoScript.start(world);
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    // Large normal file (> image_max_bytes) is accepted and typed without `@`.
    world.files.set(`${world.stagingDir}/big-file`, new Uint8Array(4096));
    await phone.call("session/prompt", {
      session,
      input_id: "f-large",
      parts: [
        { type: "text", text: "read" },
        { type: "attachment", ref: "big-file", name: "big.bin", mime: "application/octet-stream" },
      ],
    });
    expect(world.typed(session)).toContain(`read ${world.stagingDir}/big-file`);
    expect(world.typed(session)).not.toContain(`@${world.stagingDir}/big-file`);
    await echoScript.deliver!(world, session);
    await echoScript.endTurn!(world, session);
    // Unsupported image MIME is refused as `image`, accepted as `attachment`.
    expect(
      await phone.fails("session/prompt", {
        session,
        input_id: "img-tiff",
        parts: [
          { type: "text", text: "see" },
          { type: "image", ref: "t1", mime: "image/tiff" },
        ],
      }),
    ).toBe("invalid_params");
    await phone.call("session/prompt", {
      session,
      input_id: "file-tiff",
      parts: [
        { type: "text", text: "see" },
        { type: "attachment", ref: "t1", name: "scan.tiff", mime: "image/tiff" },
      ],
    });
    expect(world.typed(session)).toContain(`see ${world.stagingDir}/t1`);
  });
});

describe("dynamic bridge capabilities (update_capabilities)", () => {
  test("updateCapabilities refreshes bridge.lifecycle@1, unlocks session/create, and pushes hosts/changed only on real changes", async () => {
    const world = new World({
      adapters: [echo],
      config: {
        host: { id: "h-direct", name: "Direct" },
        lifecycle: { agents: [{ id: "echo", unavailable: { reasons: ["auth_required"] } }] },
      },
    });
    const phone = await world.connect("phone");
    const hostChanges = () => phone.outputs.flatMap((o) => (o.type === "host_changed" ? [o.host] : []));

    // Initially refused while auth_required.
    expect(await phone.fails("session/create", { agent: "echo", idempotency_key: "k1" })).toBe("launch_failed");

    // Identical update pushes nothing.
    await world.bridge.updateCapabilities({ lifecycle: { agents: [{ id: "echo", unavailable: { reasons: ["auth_required"] } }] } });
    expect(hostChanges()).toHaveLength(0);

    // Agent signs in: capabilities refresh, hosts/changed fires, and session/create succeeds.
    await world.bridge.updateCapabilities({ lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] } });
    const seen = hostChanges();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.host.id).toBe("h-direct");
    const agents = (seen[0]!.capabilities?.["bridge.lifecycle@1"] as { agents: { id: string; version?: string; unavailable?: unknown }[] } | undefined)?.agents ?? [];
    expect(agents.map((a) => [a.id, a.version, a.unavailable])).toEqual([["echo", "1.0.0", undefined]]);

    const created = (await phone.call("session/create", { agent: "echo", idempotency_key: "k2" })) as { session: { id: string } };
    expect(created.session.id).toBeTruthy();

    // New client sees refreshed capabilities in initialize.
    const tablet = await world.connect("tablet");
    const initAgents = (tablet.engine.initialized?.capabilities?.["bridge.lifecycle@1"] as { agents: { id: string; version?: string; unavailable?: unknown }[] } | undefined)?.agents ?? [];
    expect(initAgents.map((a) => [a.id, a.version, a.unavailable])).toEqual([["echo", "1.0.0", undefined]]);
  });
});
