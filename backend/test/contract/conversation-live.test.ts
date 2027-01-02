// Two paired devices, the production WebSocket gateway, node, bridge and hc adapter. Only the agent and hc server are simulated.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import claude, { input as agentInput, TESTED_VERSIONS } from "@agent-bridge/adapter-claude-code";
import { EventEnvelopeSchema, type Interaction, isJsonObject, type JsonObject, knownEvent, METHODS, utf8Encode } from "@agent-bridge/protocol";

import { CliSocketClient } from "../../src/cli/client.js";
import { archiveSession } from "../../src/hub/db/repos/session-writes.js";
import { AGENT_CATALOG } from "../../src/node/agents/catalog.js";
import { ERRORS, OPS, opMethod, type TerminalDisplay } from "../../src/ops/index.js";
import { NODE_RECONNECT_INITIAL_MS, NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { publishSummaries } from "../hub/admin/single-machine-fixtures.js";
import { fakeHerdrCoreHost, type SingleMachineHost } from "../hub/admin/single-machine-host.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { expectError, readResult } from "./case.js";
import { ids, modelAgent } from "./fixtures.js";
import { peerCli } from "./peer-cli.js";
import { contains, type Subscriber } from "./topics.js";

function conversationTest(name: string, run: (conversation: Awaited<ReturnType<typeof openConversation>>, cleanup: AsyncDisposableStack) => Promise<void>, agent = probeAgent) {
  describe(() => {
    let cleanup: AsyncDisposableStack;
    afterEach(() => cleanup.disposeAsync());
    async function runConversation() {
      await using resources = new AsyncDisposableStack();
      cleanup = resources;
      const creating = RealHubNodeFixture.create();
      let hc: SingleMachineHost | undefined;
      resources.defer(() => hc?.dispose());
      resources.defer(async () => (await creating).close());
      const f = await creating;
      if (resources.disposed) return;
      hc = fakeHerdrCoreHost(f.clock, f.scheduler);
      await run(await openConversation(f, hc, agent), resources);
    }
    test(name, runConversation);
  });
}

async function openConversation(f: RealHubNodeFixture, hc: SingleMachineHost, agent: string) {
  await f.startHub();
  const project = join(f.homeDir, "project");
  await mkdir(project);
  const node = await f.startNode({
    wrapTerminalHost: () => hc.host,
    configure: async (runtime) => {
      await runtime.repos.register(project, "added", ids.plainWorkspace);
    },
    ...(agent === modelAgent
      ? {
          adapters: [claude],
          catalog: AGENT_CATALOG,
          runner: {
            async exec(binary: string, args: readonly string[]) {
              if (binary !== "claude") return { exitCode: 127, stdout: "", stderr: "", notFound: true };
              return { exitCode: 0, stdout: args[0] === "--version" ? TESTED_VERSIONS.at(-1)! : '{"loggedIn":true}', stderr: "" };
            },
          },
        }
      : {
          catalog: { [probeAgent]: { id: probeAgent, name: "Echo", binary: "echo-agent", versionArgs: ["--version"], installable: false } },
          runner: {
            async exec(binary: string) {
              return { exitCode: binary === "echo-agent" ? 0 : 127, stdout: binary === "echo-agent" ? "1.0.0" : "", stderr: "" };
            },
          },
        }),
  });
  await f.waitForLinks(node);
  const desk = await f.openOwner();
  const phone = await f.openClient("phone", { "session.status@1": {} });
  const created = readResult(
    await desk.call(opMethod("session/create"), {
      request_id: "create-conversation",
      agent,
      device: ids.personalDevice,
      place: { workspace: ids.plainWorkspace },
    }),
    OPS["session/create"].result,
  );
  const session = created.session.id;
  await hc.waitForStart(session);
  await snapshot(desk, session);
  await snapshot(phone, session);
  const local = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
  const native = agent === modelAgent ? "33cd3d4b-2d9c-4acb-bda4-c2bb199bd119" : session;
  const hook = (event: string, fields: JsonObject = {}, target = session) =>
    local.hook({
      session_id: target,
      agent,
      body: JSON.stringify({ ...(agent === modelAgent ? { hook_event_name: event, cwd: project } : { event }), session_id: target === session ? native : target, ...fields }),
    });
  const transcript = join(f.homeDir, ".echo", "sessions", "conversation.jsonl");
  if (agent === probeAgent) {
    await mkdir(dirname(transcript), { recursive: true });
    await writeFile(transcript, JSON.stringify({ type: "session", id: session }) + "\n");
  }
  expect((await hook("SessionStart", agent === probeAgent ? { transcript_path: transcript } : {}))?.status).toBe(200);
  const append = async (record: JsonObject) => {
    await appendFile(transcript, JSON.stringify(record) + "\n");
    await node.bridge.fileChanged(transcript);
  };
  const screen = async (text: string, target = session) => {
    const seen = Promise.withResolvers<void>();
    const off = node.bridge.onInput((i) => {
      if (i.type === "screen" && i.session === target && i.snapshot.lines.some((l) => l.trimEnd() === text.split("\r\n")[0]!.trimEnd())) seen.resolve();
    });
    try {
      hc.output(target, "\x1b[2J\x1b[H" + text);
      await seen.promise;
      await node.bridge.idle();
      await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
      await node.bridge.idle();
    } finally {
      off();
    }
  };
  return { f, hc, node, desk, phone, session, hook, append, screen };
}

async function snapshot(client: Subscriber, session: string, tail = 2) {
  const sub = readResult(await client.call("session/subscribe", { session, tail_turns: tail }), METHODS["session/subscribe"].result);
  if (sub.mode !== "snapshot") throw new Error("expected a timeline snapshot");
  return sub.snapshot;
}

function notice(client: Subscriber, method: string, fields: JsonObject) {
  return client.peer.waitForNotice!((m) => isJsonObject(m) && m.method === method && contains(m.params, fields));
}

const parts = (text: string) => [{ type: "text", text }];

conversationTest("the gateway refuses and audits commands sent from the App to an archived session", async ({ f, phone, session }) => {
  expect(await archiveSession(f.db, session, new Date(f.clock.now()))).toBeDefined();
  expectError(await phone.call("session/agent_message", { session, agent: "child", text: "hello" }), "archived");
  expectError(await phone.call("session/background_stop", { session, all: true }), "archived");
  const input = "archived-command";
  expectError(await phone.call("session/command", { session, input_id: input, name: "compact" }), "archived");
  const audit = await f.db.query("select error_name from audit_log where op='session/command' and session_id=$1 and request_id=$2", [session, input]);
  expect(audit.rows).toEqual([{ error_name: "archived" }]);
});

conversationTest(
  "a live process still waiting for its first prompt reports that wait through the hub",
  async ({ phone, session, screen }) => {
    // The hosted session's stored state and the node's transient status travel independently.
    const initial = await snapshot(phone, session);
    if (initial.session.state.presence === "starting") await notice(phone, "session/event", { session, event: { type: "session_updated", patch: { state: { presence: "live" } } } });
    if (!initial.status?.awaiting_prompt) await notice(phone, "session/status", { session, awaiting_prompt: true });
    const starting = await snapshot(phone, session);
    expect(starting.session.state.presence).toBe("live");
    expect(starting.status?.awaiting_prompt).toBe(true);
    const rule = "─".repeat(60);
    await screen([rule, "❯ ", rule, "  ⏸ manual mode on"].join("\r\n"));
    await notice(phone, "session/status", { session, awaiting_prompt: null });
    expect((await snapshot(phone, session)).status?.awaiting_prompt).toBeUndefined();
  },
  modelAgent,
);

conversationTest("only the creating connection receives progress and a replay emits none", async ({ desk, phone, session }) => {
  const progress = (client: Subscriber) => client.peer.drain().filter((frame) => isJsonObject(frame) && frame.method === opMethod("session/launch_progress"));
  expect(progress(phone)).toEqual([]);
  expect(progress(desk)).toHaveLength(2);
  const replay = await desk.call(opMethod("session/create"), {
    request_id: "create-conversation",
    agent: probeAgent,
    device: ids.personalDevice,
    place: { workspace: ids.plainWorkspace },
  });
  expect(readResult(replay, OPS["session/create"].result).session.id).toBe(session);
  expect(progress(desk)).toEqual([]);
});

conversationTest("the gateway forwards the desktop display on takeover and same-size updates", async ({ node, desk, session }) => {
  const display: TerminalDisplay = { fg: "#d2d4d9", bg: "#17191d", cursor: "#ffffff", cell: [16, 36] };
  const size = { session, cols: 100, rows: 30 };
  readResult(await desk.call("terminal/take_control", { ...size, display }), METHODS["terminal/take_control"].result);
  await node.bridge.idle();
  expect(node.terminals.record(session)?.display).toEqual(display);
  const changed: TerminalDisplay = { ...display, bg: "#ffffff", cell: [18, 40] };
  readResult(await desk.call("terminal/resize", { ...size, display: changed }), METHODS["terminal/resize"].result);
  await node.bridge.idle();
  expect(node.terminals.record(session)?.display).toEqual(changed);
  readResult(await desk.call("terminal/resize", { ...size, rows: 31 }), METHODS["terminal/resize"].result);
  await node.bridge.idle();
  expect(node.terminals.record(session)?.display).toEqual(changed);
});

conversationTest("a desktop terminal draft survives a phone prompt and the submitted text appears on both devices", async ({ hc, desk, phone, session, screen, hook }) => {
  const terminal = readResult(await desk.call("terminal/attach", { session }), METHODS["terminal/attach"].result);
  readResult(await desk.call("terminal/take_control", { session, cols: 100, rows: 30 }), METHODS["terminal/take_control"].result);
  const draft = "Typed on the desktop";
  await desk.peer.terminalInput!(terminal.channel, utf8Encode(draft));
  await hc.waitForInput(session, draft);
  await screen("> " + draft);
  await notice(phone, "session/status", { session, input_draft: true });
  const remote = { session, input_id: "phone-after-draft", parts: parts("Waiting for the draft") };
  const result = readResult(await phone.call("session/prompt", remote), METHODS["session/prompt"].result);
  expect(result.state).toBe("queued");
  await notice(phone, "session/event", { session, event: { type: "input_updated", input: { id: remote.input_id, state: "queued" } } });
  expect((await snapshot(phone, session)).inputs).toContainEqual(expect.objectContaining({ id: remote.input_id, state: "queued" }));
  await desk.peer.terminalInput!(terminal.channel, utf8Encode("\r"));
  await hc.waitForInput(session, draft + "\r");
  expect((await hook("UserPromptSubmit", { prompt: draft }))?.status).toBe(200);
  for (const client of [desk, phone]) await notice(client, "session/event", { session, event: { type: "item_added", item: { body: { type: "user_message", text: draft } } } });
  expect((await hook("Stop"))?.status).toBe(200);
  await screen("> ");
  await hc.waitForInput(session, "Waiting for the draft\r");
});

conversationTest("the phone can resume a desktop prompt with uncertain delivery without duplicating it", async ({ f, hc, desk, phone, session, screen, node }) => {
  await screen("> ");
  const first = { session, input_id: "missed", parts: parts("one") };
  readResult(await desk.call("session/prompt", first), METHODS["session/prompt"].result);
  await hc.waitForInput(session, "one\r");
  await node.bridge.idle();
  await f.scheduler.advanceBy(16_000);
  await node.bridge.idle();
  expect(node.bridge.engine.inputs(session)[0]?.state).toBe("unknown");
  // Bridge idle covers the local outbox. The hub can commit the pause after the unknown input.
  const paused = { reason: "delivery_unknown", input_id: first.input_id };
  await notice(phone, "session/event", { session, event: { type: "session_updated", patch: { queue_paused: paused } } });
  const failure = await snapshot(phone, session);
  expect(failure.session.queue_paused).toEqual(paused);
  const input = failure.inputs.find((i) => i.id === first.input_id)!;
  expect(input.state).toBe("unknown");
  expect(input.error?.name).toBe("timed_out");
  expect(readResult(await desk.call("session/prompt", first), METHODS["session/prompt"].result)).toMatchObject({ replayed: true, state: "unknown" });
  const second = { session, input_id: "second", parts: parts("two") };
  expect(readResult(await phone.call("session/prompt", second), METHODS["session/prompt"].result).state).toBe("queued");
  const retry = { session, retry: { input_id: input.id, expected_rev: input.rev } };
  readResult(await phone.call("input/resume", retry), METHODS["input/resume"].result);
  await hc.waitForInput(session, "one\rtwo\r");
  expect((await desk.call("input/resume", retry)).error?.data.name).toBe("stale_request");
  await notice(desk, "session/event", { session, event: { type: "session_updated", patch: { queue_paused: null } } });
  expect((await snapshot(desk, session)).session.queue_paused).toBeUndefined();
});

conversationTest("busy prompts can be cancelled and sent into the running turn", async ({ f, hc, desk, phone, session, screen, hook }) => {
  const cli = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
  const letter = (inputId: string) => cli.call({ op: "session/read", params: { session, input_id: inputId } });
  await hook("UserPromptSubmit", { prompt: "keep running" });
  await screen("working");
  for (const id of ["one", "two", "three"]) {
    const receipt = readResult(await phone.call("session/prompt", { session, input_id: id, parts: parts(id) }), METHODS["session/prompt"].result);
    expect(receipt.state).toBe("queued");
  }
  const order = ["one", "two", "three"];
  for (const [index, id] of order.entries()) {
    await notice(desk, "session/event", { session, event: { type: "input_updated", input: { id, position: index + 1 } } });
  }
  const queue = (await snapshot(desk, session)).inputs.sort((a, b) => a.position! - b.position!);
  expect(queue.map((i) => i.id)).toEqual(order);
  readResult(await desk.call("input/cancel", { session, input_id: "two" }), METHODS["input/cancel"].result);
  readResult(await phone.call("input/send_now", { session, input_id: "three" }), METHODS["input/send_now"].result);
  await hc.waitForInput(session, "three\r");
  await hook("UserPromptSubmit", { prompt: "three" });
  readResult(await desk.call("session/interrupt", { session, idempotency_key: "stop-this-turn" }), METHODS["session/interrupt"].result);
  await hc.waitForInput(session, "\x1b");
  await hook("Stop", { interrupted: true });
  await notice(phone, "session/event", { session, event: { type: "turn_updated", turn: { status: "interrupted" } } });
  expect((await snapshot(phone, session)).session.queue_paused).toBeUndefined();
  expect(await letter("two")).toMatchObject({ ok: true, result: { turns: [], delivery: { state: "cancelled" } } });
  expect(await letter("three")).toMatchObject({ ok: true, result: { delivery: { state: "delivered", turn: "interrupted" } } });
  await screen("> ");
  await hc.waitForInput(session, "one\r");
});

conversationTest("a returning phone can page through hundreds of messages and see the last turn exactly once", async ({ f, phone, desk, session, append, node }) => {
  const since = (await snapshot(phone, session)).cursor;
  await phone.peer.close();
  f.clock.advance(10 * 60 * 1000);
  const turns = Array.from({ length: 201 }, (_, i) => ({ prompt: "Prompt " + i, reply: "Reply " + i }));
  await append({ type: "history", turns });
  await node.bridge.idle();
  await node.store.flush();
  await f.wire.settled();
  const returned = await f.openClient("phone");
  const catchup = readResult(await returned.call("session/subscribe", { session, after: since, tail_turns: 2 }), METHODS["session/subscribe"].result);
  if (catchup.mode === "replay") await notice(returned, "session/synced", { session });
  const tail = await snapshot(returned, session);
  expect(tail.turns).toHaveLength(2);
  expect(tail.items).toHaveLength(4);
  const found = [...tail.items];
  let before = tail.before;
  const tokens = new Set<string>();
  while (before) {
    expect(tokens.has(before)).toBe(false);
    tokens.add(before);
    const page = readResult(await returned.call("session/history", { session, epoch: tail.cursor.epoch, before, turns: 31 }), METHODS["session/history"].result);
    expect(page.turns.length).toBeLessThanOrEqual(31);
    found.unshift(...page.items);
    before = page.before;
  }
  expect(new Set(found.map((i) => i.id)).size).toBe(402);
  expect(found.map((i) => ("text" in i.body ? i.body.text : undefined))).toEqual(turns.flatMap((t) => [t.prompt, t.reply]));
  const one = readResult(await desk.call("session/turn", { session, epoch: tail.cursor.epoch, turn: tail.turns.at(-1)!.id }), METHODS["session/turn"].result);
  expect(one.items.map((i) => i.id)).toEqual(found.slice(-2).map((i) => i.id));
});

async function interactionNotice(client: Subscriber, session: string, matches: (card: Interaction) => boolean) {
  let card: Interaction | undefined;
  await client.peer.waitForNotice!((m) => {
    if (!isJsonObject(m) || m.method !== "session/event") return false;
    const envelope = EventEnvelopeSchema.parse(m.params);
    const event = knownEvent(envelope.event);
    if (envelope.session !== session || (event?.type !== "interaction_opened" && event?.type !== "interaction_updated")) return false;
    if (!matches(event.interaction)) return false;
    card = event.interaction;
    return true;
  });
  if (!card) throw new Error("no matching interaction");
  return card;
}

function opened(client: Subscriber, session: string, kind: Interaction["kind"], id?: string) {
  return interactionNotice(client, session, (card) => card.kind === kind && (id === undefined || card.id === id) && card.state === "pending" && card.answerable.includes("client"));
}

conversationTest(
  "a phone and desktop see the same permission, question and plan and the winning answer",
  async ({ hc, desk, phone, hook, session, screen }) => {
    const decision = hook("PermissionRequest", { tool_name: "Read", tool_input: { file_path: "note.txt" } });
    const permission = await opened(desk, session, "permission");
    expect((await opened(phone, session, "permission")).occurrence).toBe(permission.occurrence);
    const choose = (interaction: typeof permission) => ({ session, interaction: interaction.id, occurrence: interaction.occurrence, idempotency_key: "answer-" + interaction.id });
    const allow = permission.options.find((o) => o.kind === "allow_once")!.id;
    readResult(await phone.call("interaction/respond", { ...choose(permission), option: allow }), METHODS["interaction/respond"].result);
    expect(JSON.parse((await decision)!.body).hookSpecificOutput.decision.behavior).toBe("allow");
    const resolved = (client: Subscriber, id: string) => notice(client, "session/event", { session, event: { type: "interaction_updated", interaction: { id, state: "resolved" } } });
    await resolved(desk, permission.id);
    const questionReply = hook("PermissionRequest", {
      tool_name: "AskUserQuestion",
      tool_input: {
        questions: [
          {
            question: "Which color?",
            header: "Color",
            multiSelect: false,
            options: [
              { label: "Blue", description: "blue" },
              { label: "Green", description: "green" },
            ],
          },
        ],
      },
    });
    const question = await opened(phone, session, "question");
    const q = question.questions![0]!;
    readResult(await desk.call("interaction/respond", { ...choose(question), answers: [{ question: q.id, options: [q.options![0]!.id] }] }), METHODS["interaction/respond"].result);
    expect(JSON.parse((await questionReply)!.body).hookSpecificOutput.decision.updatedInput.answers).toEqual({ "Which color?": "Blue" });
    await resolved(phone, question.id);
    await hook("PermissionRequest", { tool_name: "ExitPlanMode", tool_input: { plan: "Run the tests" } });
    await screen("Would you like to proceed?\r\n❯ 1. Yes, and use auto mode\r\n  2. Yes, manually approve edits\r\n  3. Tell Claude what to change\r\n");
    const plan = await opened(desk, session, "plan_approval");
    expect((await opened(phone, session, "plan_approval")).id).toBe(plan.id);
    const answer = phone.call("interaction/respond", { ...choose(plan), option: plan.options.find((o) => o.next_mode === "default")!.id });
    await hc.waitForInput(session, "2");
    await screen("Running the plan");
    readResult(await answer, METHODS["interaction/respond"].result);
    await resolved(desk, plan.id);
  },
  modelAgent,
);

conversationTest("a question answered at the terminal updates the same card on both clients", async ({ hc, desk, phone, session, append, hook, screen }) => {
  await hook("UserPromptSubmit", { prompt: "choose a color" });
  await screen("> ");
  await append({ type: "question", id: "terminal-question", questions: [{ id: "q1", text: "Color?", mode: "text" }] });
  const card = await opened(phone, session, "question");
  expect(card.state).toBe("pending");
  const t = readResult(await desk.call("terminal/attach", { session }), METHODS["terminal/attach"].result);
  await desk.peer.terminalInput!(t.channel, utf8Encode("blue\r"));
  await hc.waitForInput(session, "blue\r");
  await append({ type: "answer", interaction: card.id, by: "terminal", answers: [{ question: "q1", text: "blue" }] });
  for (const client of [desk, phone]) {
    await notice(client, "session/event", {
      session,
      event: {
        type: "interaction_updated",
        interaction: { id: card.id, occurrence: card.occurrence, state: "resolved", resolution: { by: { route: "terminal" }, answers: [{ question: "q1", text: "blue" }] } },
      },
    });
  }
});

conversationTest("hub and node can restart around the same hc terminal and the returning client can send again", async ({ f, hc, node, desk, session, hook, append, screen }) => {
  await screen("> ");
  await hook("UserPromptSubmit", { prompt: "remember this turn" });
  await append({ type: "agent", id: "prior", text: "recorded before restart" });
  await hook("Stop");
  await notice(desk, "session/event", { session, event: { type: "turn_updated", turn: { status: "completed" } } });
  const before = await snapshot(desk, session);
  const address = (await hc.waitForStart(session)).terminal;
  await f.stopHub();
  hc.output(session, "while hub offline\r\n");
  await node.terminals.settled(session);
  await node.bridge.idle();
  await f.startHub();
  await f.scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS);
  await f.waitForLinks(node);
  await node.stop({ detachTerminals: true });
  await f.wire.settled();
  hc.output(session, "while node offline\r\n");
  const offline = await f.openClient("phone");
  expect((await snapshot(offline, session)).items.some((i) => i.fallback === "recorded before restart")).toBe(true);
  readResult(await offline.call("session/set_meta", { session, title: "edited offline", idempotency_key: "rename-offline" }), METHODS["session/set_meta"].result);
  expect((await offline.call("session/prompt", { session, input_id: "offline", parts: parts("offline input") })).error?.data.name).toBe("host_unreachable");
  const restarted = await f.startNode({ wrapTerminalHost: () => hc.reconnect() });
  await f.waitForLinks(restarted);
  expect(restarted.reattachedTerminals).toContainEqual(expect.objectContaining({ session, alive: true }));
  expect((await hc.waitForStart(session)).terminal).toBe(address);
  expect(restarted.terminals.snapshot(session)?.lines.join("\n")).toContain("while node offline");
  const rejoined = await f.openOwner();
  const sync = readResult(await rejoined.call("session/subscribe", { session, after: before.cursor }), METHODS["session/subscribe"].result);
  if (sync.mode === "replay") await notice(rejoined, "session/synced", { session });
  const end = await snapshot(rejoined, session);
  expect(end.items.filter((i) => i.fallback === "recorded before restart")).toHaveLength(1);
  expect(end.session.title).toBe("edited offline");
  hc.output(session, "\x1b[2J\x1b[H> ");
  await restarted.terminals.settled(session);
  await restarted.bridge.idle();
  const sent = readResult(await rejoined.call("session/prompt", { session, input_id: "after-restart", parts: parts("after restart") }), METHODS["session/prompt"].result);
  expect(sent.state).toBe("sending");
  await hc.waitForInput(session, "after restart\r");
});

conversationTest("configuration, commands, actions and rewind operate through the advertised controls", async ({ f, hc, session, desk, phone, screen, hook, append }, cleanup) => {
  await screen("> ");
  await notice(desk, "session/event", { session, event: { type: "session_updated", patch: { config: [{ id: "model" }] } } });
  const settings = await snapshot(desk, session);
  const model = settings.session.config!.find((option) => option.id === "model")!;
  const value = model.choices!.find((choice) => choice.value !== model.value)!.value;
  const change = desk.call("session/set_config", { session, id: model.id, value, idempotency_key: "change-model" });
  await hc.waitForInput(session, "/config model " + value + "\r");
  await append({ type: "config", id: model.id, value });
  expect(readResult(await change, METHODS["session/set_config"].result).restarted).toBe(false);
  await notice(phone, "session/event", { session, event: { type: "session_updated", patch: { config: [{ id: model.id, value }] } } });
  await hook("Stop");
  const commands = settings.session.commands!;
  const command = commands.find((c) => c.name === "compact")!;
  expect(readResult(await phone.call("session/command", { session, input_id: "cmd", name: command.name, args: "notes" }), METHODS["session/command"].result).input_id).toBe("cmd");
  await hc.waitForInput(session, "/compact notes\r");
  await hook("UserPromptSubmit", { prompt: "/compact notes" });
  await hook("Stop");
  const action = settings.session.actions!.find((a) => a.available)!;
  readResult(await desk.call("session/action", { session, input_id: "act", action: action.id }), METHODS["session/action"].result);
  await hc.waitForInput(session, "/compact\r");
  await hook("UserPromptSubmit", { prompt: "/compact" });
  await hook("Stop");
  await notice(desk, "session/event", { session, event: { type: "turn_updated", turn: { input: "act", status: "completed" } } });
  const timeline = await snapshot(desk, session);
  const to = timeline.turns.at(-1)!.id;
  const preview = readResult(await desk.call("session/rewind", { session, to, preview: true }), METHODS["session/rewind"].result);
  if (!("token" in preview)) throw new Error("rewind needs a preview token");
  readResult(await desk.call("session/rewind", { session, token: preview.token, idempotency_key: "rewind-latest" }), METHODS["session/rewind"].result);
  await hc.waitForInput(session, "/rewind " + to + "\r");
  // The phone requests its snapshot while the desktop's new epoch is being committed.
  const writing = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let rewinding = false;
  const runTransaction = f.db.transaction.bind(f.db);
  const holdTransactions = spyOn(f.db, "transaction").mockImplementation(async (run) => {
    if (rewinding) await release.promise;
    return runTransaction(run);
  });
  const engine = f.hub.aggregator.engine;
  const handle = engine.handle.bind(engine);
  const observe = spyOn(engine, "handle").mockImplementation((input) => {
    const outputs = handle(input);
    if (outputs.some((o) => o.type === "hosted_write" && o.session === session && o.writes.some((w) => w.type === "begin_epoch" && w.epoch > timeline.cursor.epoch))) {
      rewinding = true;
      writing.resolve();
    }
    if (outputs.some((o) => o.type === "read_turns" && o.session === session && o.epoch === timeline.cursor.epoch)) reading.resolve();
    return outputs;
  });
  cleanup.defer(() => {
    release.resolve();
    observe.mockRestore();
    holdTransactions.mockRestore();
  });
  const rewind = append({ type: "rewind", to });
  await writing.promise;
  const pending = phone.call("session/subscribe", { session, tail_turns: 2 }).then((reply) => readResult(reply, METHODS["session/subscribe"].result));
  const result = Promise.race([pending, notice(phone, "session/reset", { session })]);
  await reading.promise;
  release.resolve();
  const reply = await result;
  if (reply?.mode !== "snapshot") throw new Error("the pending subscription did not receive a snapshot reply");
  expect(reply.reset).toBe("epoch_changed");
  const after = reply.snapshot;
  expect(after.cursor.epoch).toBeGreaterThan(timeline.cursor.epoch);
  expect(after.turns.some((t) => t.id === to)).toBe(false);
  await rewind;
  await notice(desk, "session/reset", { session, reason: "rewound" });
});

conversationTest("editing a permitted tool call or releasing it to the terminal settles its held hook", async ({ session, desk, phone, hook }) => {
  const editId = "edit-tool";
  const request = hook("PermissionRequest", { id: editId, tool: "Read", input: { path: "a" } });
  const card = await opened(phone, session, "permission", editId);
  const params = { session, interaction: card.id, occurrence: card.occurrence };
  const edited = readResult(await phone.call("interaction/approve_edited", { ...params, edited_input: { path: "b" }, idempotency_key: "edited" }), METHODS["interaction/approve_edited"].result);
  expect(edited.resolution.outcome).toBe("allowed");
  expect(JSON.parse((await request)!.body)).toMatchObject({ decision: "allow", input: { path: "b" } });

  const localId = "local-choice";
  const held = hook("PermissionRequest", { id: localId, tool: "Read", input: { path: "c" } });
  const local = await opened(desk, session, "permission", localId);
  readResult(await desk.call("interaction/release", { session, interaction: local.id, occurrence: local.occurrence }), METHODS["interaction/release"].result);
  expect(await held).toEqual({ status: 200, body: "" });
  const released = await interactionNotice(phone, session, (card) => card.id === local.id && card.rev > local.rev && !card.answerable.includes("client"));
  expect(released.answerable).toEqual(["terminal"]);
});

conversationTest("offline full tool output is decoded from hosted records and paged in bytes", async ({ f, session, desk, node, hook, append }) => {
  await hook("UserPromptSubmit", { prompt: "read tool output" });
  const output = "x".repeat(70 * 1024) + "€end";
  const bytes = utf8Encode(output).length;
  await append({ type: "tool_call", id: "long-output", name: "Read" });
  await append({ type: "tool_result", id: "long-output", output });
  await hook("Stop");
  await notice(desk, "session/event", { session, event: { type: "item_updated", item: { id: "long-output", final: true } } });
  const snap = await snapshot(desk, session);
  const item = snap.items.find((i) => i.body.type === "tool_call")!;
  const field = "output" in item.body ? item.body.output : undefined;
  expect(isJsonObject(field) ? field.truncated : undefined).toBe("bridge");
  await node.store.flush();
  await node.stop({ detachTerminals: true });
  await f.wire.settled();
  const page = readResult(await desk.call("item/content", { session, item: item.id, field: "output", offset: bytes - 5, length: 6 }), METHODS["item/content"].result);
  expect(page).toMatchObject({ text: "€end", offset: bytes - 6, total_bytes: bytes, eof: true });
});

conversationTest("a fork starts a second hc terminal in the selected project and keeps the parent running", async ({ hc, session, desk, phone, append, hook }) => {
  await hook("UserPromptSubmit", { prompt: "parent turn" });
  await append({ type: "agent", id: "parent-answer", text: "parent reply" });
  await hook("Stop");
  await notice(desk, "session/event", { session, event: { type: "turn_updated", turn: { status: "completed" } } });
  const parent = await snapshot(desk, session);
  const preview = readResult(await desk.call("session/fork", { session, preview: true, at: parent.turns.at(-1)!.id }), METHODS["session/fork"].result);
  if (!("token" in preview)) throw new Error("missing fork preview");
  expect(preview.turns).toBe(1);
  const params = { session, token: preview.token, idempotency_key: "fork-this-turn", first_input: { input_id: "fork-prompt", parts: parts("continue here") } };
  const fork = readResult(await desk.call("session/fork", params), METHODS["session/fork"].result);
  if (!("session" in fork)) throw new Error("missing forked session");
  expect(fork.session.origin).toMatchObject({ kind: "fork", from_session: session });
  expect(fork.first_input?.input_id).toBe("fork-prompt");
  const child = await hc.waitForStart(fork.session.id);
  const original = await hc.waitForStart(session);
  expect(child.cwd).toBe(original.cwd);
  expect(child.terminal).not.toBe(original.terminal);
  expect((await snapshot(phone, fork.session.id)).session.id).toBe(fork.session.id);
  expect((await snapshot(desk, session)).session.state.presence).toBe("live");
});

conversationTest(
  "a phone opens the fork history immediately and the desktop's first input is delivered when the native copy arrives",
  async ({ f, hc, node, desk, phone, session, hook, screen }) => {
    const directory = join(f.homeDir, ".claude/projects/-project");
    await mkdir(directory, { recursive: true });
    const parentPath = join(directory, "33cd3d4b-2d9c-4acb-bda4-c2bb199bd119.jsonl");
    await hook("SessionStart", { transcript_path: parentPath });
    const rule = "─".repeat(60);
    const ready = [rule, "❯ ", rule, "  ⏸ manual mode on"].join("\r\n");
    await screen(ready);
    const first = { type: "user", uuid: "parent-user", parentUuid: null, promptId: "first", message: { role: "user", content: "from phone" } };
    const reply = { type: "assistant", uuid: "reply", parentUuid: first.uuid, message: { role: "assistant", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" } };
    const phoneInput = { session, input_id: "phone-parent", parts: parts(first.message.content) };
    readResult(await phone.call("session/prompt", phoneInput), METHODS["session/prompt"].result);
    await hc.waitForInput(session, first.message.content + "\r");
    await hook("UserPromptSubmit", { prompt: first.message.content, prompt_id: first.promptId });
    await writeFile(parentPath, [first, reply].map((r) => JSON.stringify(r) + "\n").join(""));
    await node.bridge.fileChanged(parentPath);
    await hook("Stop");
    await notice(phone, "session/event", { session, event: { type: "turn_updated", turn: { id: first.promptId, status: "completed" } } });
    const parent = await snapshot(phone, session);
    const source = parent.items.find((item) => item.id === first.uuid)!.ext;
    expect(source?._cove).toMatchObject({ from: { kind: "device", client: ids.phoneClient } });
    expect(parent.turns[0]?.input).toBe(phoneInput.input_id);
    expect(parent.items[0]?.body).toMatchObject({ input_id: phoneInput.input_id });
    const preview = readResult(await desk.call("session/fork", { session, at: first.promptId, preview: true }), METHODS["session/fork"].result);
    if (!("token" in preview)) throw new Error("missing preview");
    const next = { ...first, uuid: "child-user", promptId: "second", parentUuid: reply.uuid, message: { role: "user", content: "continue here" } };
    const fork = readResult(
      await desk.call("session/fork", { session, token: preview.token, idempotency_key: "delayed-copy", first_input: { input_id: "desk-child", parts: parts(next.message.content) } }),
      METHODS["session/fork"].result,
    );
    if (!("session" in fork)) throw new Error("missing fork");
    const child = fork.session.id;
    const view = await snapshot(phone, child);
    expect(view.session.origin).toEqual({ kind: "fork", from_session: session, from_item: reply.uuid });
    expect(view.items.map((i) => i.id)).toEqual([first.uuid, reply.uuid]);
    expect(view.items[0]).toMatchObject({ body: { origin: "client" }, ext: source });
    expect(view.turns[0]).not.toHaveProperty("input");
    expect(view.items[0]?.body).not.toHaveProperty("input_id");
    const childPath = join(directory, child + ".jsonl");
    await hook("SessionStart", { source: "resume", transcript_path: childPath }, child);
    await screen(ready, child);
    await hc.waitForInput(child, next.message.content + "\r");
    await hook("UserPromptSubmit", { prompt: next.message.content, prompt_id: next.promptId }, child);
    await writeFile(childPath, [{ ...first, promptId: "rewritten" }, reply, next].map((r) => JSON.stringify(r) + "\n").join(""));
    await node.bridge.fileChanged(childPath);
    await notice(phone, "session/event", { session: child, event: { type: "input_updated", input: { id: "desk-child", state: "delivered", item: next.uuid } } });
    const after = await snapshot(phone, child);
    expect(after.items.map((i) => i.id)).toEqual([first.uuid, reply.uuid, next.uuid]);
    expect(after.items[0]?.ext).toEqual(source);
    expect(after.turns.at(-1)?.input).toBe("desk-child");
    expect(after.items[2]?.body).toMatchObject({ origin: "client", input_id: "desk-child" });
    expect(after.items[2]?.ext?._cove).toMatchObject({ from: { kind: "device", client: ids.ownerClient } });
    expect(after.session.queue_paused).toBeUndefined();
    expect((await snapshot(desk, session)).items).toEqual(parent.items);
  },
  modelAgent,
);

conversationTest(
  "a CLI peer reads a question reference and answers it with free text and its verified source",
  async ({ f, session, phone, hook }) => {
    const cli = peerCli(f, f.homeDir, session);
    const response = hook("PermissionRequest", {
      tool_name: "AskUserQuestion",
      tool_input: {
        questions: [
          {
            question: "Which color?",
            header: "Color",
            multiSelect: false,
            options: [
              { label: "Blue", description: "blue" },
              { label: "Green", description: "green" },
            ],
          },
        ],
      },
    });
    const card = await opened(phone, session, "question");
    const shown = await cli(["get"]);
    const ref = shown.interactions.find((i: { id: string }) => i.id === card.id)?.request;
    expect(typeof ref).toBe("string");
    const held = await cli(["send", session, "After this card", "--request-id", "after-question"]);
    expect(held.queue_reason).toBe("pending_interaction");
    await notice(phone, "session/event", { session, event: { type: "input_updated", input: { id: held.input_id, state: "queued" } } });
    expect((await cli(["get"])).inputs.some((input: { id: string }) => input.id === held.input_id)).toBe(true);
    await cli(["send", "--cancel", held.input_id]);
    // Only the sender's own withdrawal needs no report. The user takes the other one back.
    for (const id of ["own", "other"]) await cli(["send", session, id, "--report", "on", "--request-id", id]);
    await cli(["send", "--cancel", `${session}:own`]);
    await phone.call("input/cancel", { session, input_id: `${session}:other` });
    const open = await f.db.query("select input_id,finished from delegations where session_id=$1 and input_id in ($2,$3) order by input_id desc", [session, `${session}:own`, `${session}:other`]);
    expect(open.rows.map((row) => row.finished)).toEqual([true, false]);
    const result = await cli(["answer", session, ref, "--text", "Orange"]);
    expect(result.resolution.ext._cove).toMatchObject({ by: { kind: "agent", session, via: "cli" } });
    expect(JSON.parse((await response)!.body).hookSpecificOutput.decision.updatedInput.answers).toEqual({ "Which color?": "Orange" });
  },
  modelAgent,
);

conversationTest(
  "background work, child permissions, wake events and write errors survive node and hub",
  async ({ f, node, desk, phone, session, hook }, cleanup) => {
    const cli = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const transcript = join(f.homeDir, ".claude/projects/-project/33cd3d4b-2d9c-4acb-bda4-c2bb199bd119.jsonl");
    await mkdir(dirname(transcript), { recursive: true });
    await writeFile(transcript, "");
    await hook("SessionStart", { transcript_path: transcript });
    const agent = "child-one";
    const tool = { tool_use_id: "call-agent", tool_name: "Agent", tool_input: { description: "Inspect", run_in_background: true } };
    await hook("UserPromptSubmit", { prompt: "start", prompt_id: "launch" });
    await hook("PreToolUse", tool);
    await hook("SubagentStart", { agent_id: agent, agent_type: "review" });
    await hook("PostToolUse", { ...tool, tool_response: { agentId: agent, status: "async_launched", isAsync: true } });
    const watch = { tool_use_id: "call-watch", tool_name: "Monitor", tool_input: { description: "Watch", command: "cat channel", timeout_ms: 120000 } };
    await hook("PreToolUse", watch);
    await hook("PostToolUse", { ...watch, tool_response: { taskId: "watch", timeoutMs: 120000 } });
    const user = { type: "user", uuid: "start", promptId: "launch", parentUuid: null, message: { role: "user", content: "start" } };
    const content = [tool, watch].map((t) => ({ type: "tool_use", id: t.tool_use_id, name: t.tool_name, input: t.tool_input }));
    const calls = { type: "assistant", uuid: "calls", parentUuid: "start", message: { role: "assistant", content, stop_reason: "tool_use" } };
    await appendFile(transcript, [user, calls].map((r) => JSON.stringify(r) + "\n").join(""));
    await node.bridge.fileChanged(transcript);
    await node.bridge.idle();
    const { state, capabilities } = (await snapshot(phone, session)).session;
    expect(capabilities["session.agent_message@1"]).toMatchObject({ while_running: "queue" });
    expect(capabilities["session.background_stop@1"]).toMatchObject({ per_task: ["shell", "subagent", "monitor"], stop_all: false });
    expect(state.subagents).toMatchObject([{ id: agent, status: "running" }]);
    expect(state.background).toMatchObject({ count: 2 });
    // Simulate the terminal acknowledgements only. The bridge chooses the target and owns idempotency.
    const send = spyOn(agentInput, "agent_message").mockReturnValue({ step: () => ({ type: "done", value: { state: "queued" } }) });
    cleanup.defer(() => send.mockRestore());
    const stop = spyOn(agentInput, "background_stop").mockReturnValue({ step: () => ({ type: "done" }) });
    cleanup.defer(() => stop.mockRestore());
    const command = peerCli(f, f.homeDir);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await command(["agent", "send", session, agent, "go", "--request-id", "send-one"])).toEqual({ state: "queued" });
      expect(readResult(await phone.call("session/background_stop", { session, task: "watch", idempotency_key: "stop-one" }), METHODS["session/background_stop"].result)).toEqual({});
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1]).toEqual({ agent, text: "go" });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.calls[0]?.[1]).toMatchObject({ task: { id: "watch", kind: "monitor" } });

    const request = hook("PermissionRequest", { agent_id: agent, agent_type: "review", tool_name: "Read", tool_input: { file_path: "note" } });
    const card = await opened(desk, session, "permission");
    expect(card.subagent?.id).toBe(agent);
    expect((await snapshot(phone, session)).interactions[0]?.subagent).toEqual(card.subagent);
    const get = await peerCli(f, f.homeDir)(["get", session]);
    expect(get.interactions[0].subagent).toEqual(card.subagent);
    await publishSummaries(node, f.scheduler);
    await f.hub.idle();
    const list = readResult(await phone.call(opMethod("session/list"), { session }), OPS["session/list"].result);
    expect(list.items[0]?.background).toEqual({ count: 2, status: "waiting" });
    expect((await request)?.status).toBe(200);
    await hook("PostToolUse", { tool_use_id: "read-child", agent_id: agent, tool_name: "Read", tool_input: { file_path: "note" }, tool_response: { content: "ok" } });
    await hook("Stop");
    await hook("UserPromptSubmit", {
      prompt_id: "wake",
      prompt:
        "<task-notification>\n<task-id>watch</task-id>\n<tool-use-id>call-watch</tool-use-id>\n<status>completed</status>\n<summary>Monitor stream ended</summary>\n<event>line one</event>\n</task-notification>",
    });
    await hook("Stop");
    await node.bridge.idle();
    await publishSummaries(node, f.scheduler);
    await f.hub.idle();
    const after = await snapshot(desk, session);
    expect(after.turns.at(-1)?.wake).toMatchObject({ kind: "monitor", task: "watch" });
    expect(after.items.find((i) => i.id === after.turns.at(-1)?.wake?.event)).toMatchObject({ body: { type: "background_event", kind: "monitor", task: "watch", seq: 1, text: "line one" } });
    expect(after.session.state.background).toMatchObject({ count: 1, ended: [{ id: "watch", status: "completed" }] });
    expect(await peerCli(f, f.homeDir)(["bg", "events", session, "watch"])).toMatchObject({ items: [{ seq: 1, text: "line one" }] });
    expect(await phone.call("session/agent_message", { session, agent: "missing", text: "go" })).toMatchObject({ error: { code: ERRORS.unknown_subagent.code, data: { name: "unknown_subagent" } } });
    expect(await desk.call("session/background_stop", { session, task: "watch" })).toMatchObject({ error: { code: ERRORS.task_not_stoppable.code, data: { name: "task_not_stoppable" } } });
    expect(await desk.call("session/background_stop", { session, task: "missing" })).toMatchObject({ error: { code: ERRORS.unknown_task.code, data: { name: "unknown_task" } } });
    expect(await cli.call({ op: "session/background_stop", params: { session, all: true } })).toMatchObject({ ok: false, error: { name: "capability_missing" } });
    expect(await cli.call({ op: "session/agent_message", params: { session, agent: "missing", text: "go" } })).toMatchObject({ ok: false, error: { name: "unknown_subagent" } });
  },
  modelAgent,
);
