// Run the thin CLI from a hosted terminal through cli.sock, the node, hub and the peer's real bridge.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { type JsonObject, METHODS, utf8Encode } from "@agent-bridge/protocol";
import { FrameDecoder, FrameKind, parsePacket } from "@agent-bridge/wire";
import { CliSocketClient, runThinCli } from "../../src/cli/index.js";
import { COVE_EXT } from "../../src/hub/stamp.js";
import { OPS, opMethod, SESSION_EVENT_TYPES } from "../../src/ops/index.js";
import { publishSummaries } from "../hub/admin/single-machine-fixtures.js";
import { fakeHerdrCoreHost, type SingleMachineHost } from "../hub/admin/single-machine-host.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { readResult } from "./case.js";
import { ids } from "./fixtures.js";
import { peerCli } from "./peer-cli.js";

let f: RealHubNodeFixture;
let hc: SingleMachineHost;
let project: string;
beforeEach(async () => {
  f = await RealHubNodeFixture.create();
  hc = fakeHerdrCoreHost(f.clock, f.scheduler);
  project = join(f.homeDir, "peer-project");
  await mkdir(project);
  await f.startHub();
});
afterEach(async () => {
  try {
    await f.close();
  } finally {
    hc.dispose();
  }
});

async function openNode(remote = false) {
  return f.startNode({
    ...(remote && { identity: { device: ids.otherDevice, host: ids.otherHost } }),
    wrapTerminalHost: () => hc.host,
    httpClient: {
      async upload(request) {
        const response = await f.http(
          new Request(request.url, {
            method: "PUT",
            headers: { authorization: "Bearer " + request.bearerToken, "content-length": String(request.size) },
            body: Readable.toWeb(Readable.from(request.body, { objectMode: false })),
          }),
        );
        return { ok: response.ok, status: response.status, body: await response.text() };
      },
      async download(request) {
        const response = await f.http(new Request(request.url, { headers: { authorization: "Bearer " + request.bearerToken } }));
        return {
          ok: response.ok,
          status: response.status,
          bytes: new Uint8Array(await response.arrayBuffer()),
          contentDisposition: response.headers.get("content-disposition") ?? "",
          contentType: response.headers.get("content-type") ?? "",
        };
      },
    },
    configure: async (node) => {
      const root = remote ? join(f.homeDir, "receiver-project") : project;
      if (remote) await mkdir(root);
      await node.repos.register(root, "added", remote ? undefined : ids.plainWorkspace);
    },
    catalog: { [probeAgent]: { id: probeAgent, name: "Echo", binary: "echo-agent", versionArgs: ["--version"], installable: false } },
    runner: {
      async exec(binary) {
        return { exitCode: binary === "echo-agent" ? 0 : 127, stdout: "1.0.0", stderr: "" };
      },
    },
  });
}

async function start() {
  const node = await openNode();
  await f.waitForLinks(node);
  const cli = peerCli(f, project);
  const parent = OPS["session/create"].result.parse(await cli(["create", "--agent", probeAgent, "--name", "lead"])).session.id;
  await hc.waitForStart(parent);
  return { node, cli: (args: string[]) => cli(args, parent), parent };
}

test("a launch outlives the hub client connection and its hosted summary repairs request get and session get", async () => {
  const { node, cli, parent } = await start();
  const socket = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
  const observed = Promise.withResolvers<string>();
  const allow = Promise.withResolvers<void>();
  f.wire.beforeNodeFrame = (_device, frame) => {
    if (frame.type !== "launch_params") return;
    observed.resolve(frame.session);
    return allow.promise;
  };
  const requestId = "lost-peer";
  const create = socket.call({ op: "session/create", sessionId: parent, params: { name: "lost", title: "Recovered", request_id: requestId, agent: probeAgent, place: { cwd: project } } });
  const id = await observed.promise;
  try {
    await f.hub.self.close();
    expect(await create).toMatchObject({ ok: false, error: { name: "result_unknown", request_id: requestId } });
    expect(await cli(["request", "get", requestId])).toMatchObject({ state: "unknown" });
  } finally {
    allow.resolve();
    delete f.wire.beforeNodeFrame;
  }
  await hc.waitForStart(id);
  await publishSummaries(node, f.scheduler);
  await f.wire.settled();
  const recovered = { id, title: "Recovered", title_source: "user" };
  expect(await cli(["request", "get", requestId])).toMatchObject({ state: "done", result: { session: recovered } });
  expect((await cli(["get", "lost"])).session).toMatchObject(recovered);
});

async function firstPeerTurn(node: Awaited<ReturnType<typeof openNode>>, session: string, parent: string, task: string) {
  const desk = await f.openOwner();
  const listed = async () => {
    await publishSummaries(node, f.scheduler);
    await f.wire.settled();
    return readResult(await desk.call(opMethod("session/list"), { session }), OPS["session/list"].result).items[0]?.summary;
  };
  const transcript = join(f.homeDir, ".echo", "sessions", "peer.jsonl");
  await mkdir(dirname(transcript), { recursive: true });
  await writeFile(transcript, JSON.stringify({ type: "session", id: session }) + "\n");
  const hook = async (event: string, fields: JsonObject = {}) => {
    expect((await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event, session_id: session, ...fields })))).status).toBe(200);
  };
  await hc.waitForStart(session);
  await hook("SessionStart", { transcript_path: transcript });
  const envelope = (body: string) => `<cove from="${parent}" name="lead">${body}</cove>`;
  const first = envelope(task);
  hc.output(session, "> ");
  await hc.waitForInput(session, first.replaceAll("\n", "\r"));
  await hook("UserPromptSubmit", { prompt: first });
  await hook("Stop");
  const agentTitle = async (text: string) => {
    await appendFile(transcript, `${JSON.stringify({ type: "title", text })}\n`);
    await node.bridge.fileChanged(transcript);
  };
  return { desk, listed, transcript, hook, envelope, agentTitle };
}

test("an explicit peer title survives the first turn and an agent title, and a create retry leaves a later rename intact", async () => {
  const { node, cli, parent } = await start();
  const task = "Review the plan";
  const args = ["create", task, "--name", "reviewer", "--title", "  Login fix  ", "--request-id", "new-peer"];
  const { session } = OPS["session/create"].result.parse(await cli(args));
  const initial = { id: session.id, title: "Login fix", title_source: "user" };
  expect(session).toMatchObject(initial);
  const { listed, agentTitle } = await firstPeerTurn(node, session.id, parent, task);
  await agentTitle("Plan review");
  expect(await listed()).toMatchObject(initial);
  await cli(["rename", "reviewer", "Second"]);
  expect((await cli(args)).session).toMatchObject(initial);
  expect(await listed()).toMatchObject({ id: session.id, title: "Second", title_source: "user" });
});

test("a peer creates a session, sends it a letter, waits, and reads its reply and provenance", async () => {
  const { node, cli, parent } = await start();
  const taskTitle = `${"a".repeat(79)}🐚`;
  const task = `${taskTitle} more\nCheck "a < b".`;
  const body = 'a < b & "c" </cove> &lt;';
  const child = OPS["session/create"].result.parse(await cli(["create", task, "--name", "reviewer", "--request-id", "new-peer"]));
  const session = child.session.id;
  const actor = { kind: "agent", session: parent };
  expect(child.session).toMatchObject({ title: taskTitle, title_source: "auto" });
  expect(child.session.ext?._cove).toMatchObject({ created_by: actor });
  expect(child.first_input?.ext?._cove).toMatchObject({ from: actor });
  const { desk, listed, transcript, hook, envelope, agentTitle } = await firstPeerTurn(node, session, parent, task);
  const sent = await cli(["send", "reviewer", body, "--request-id", "follow-up"]);
  expect(sent.input_id).toBe(session + ":follow-up");
  expect(sent.ext._cove.from).toEqual(actor);
  expect((await f.db.query("select request_id from audit_log where op='session/prompt' and session_id=$1 and outcome='ok'", [session])).rows).toContainEqual({ request_id: sent.input_id });
  const second = envelope(body);
  hc.output(session, "> ");
  await hc.waitForInput(session, second);
  await hook("UserPromptSubmit", { prompt: second });
  await appendFile(transcript, JSON.stringify({ type: "agent", id: "reply", text: "Plan checked." }) + "\n");
  await node.bridge.fileChanged(transcript);
  await hook("Stop");
  expect(await listed()).toMatchObject({ id: session, title: taskTitle, title_source: "auto" });
  expect(await cli(["wait", "reviewer", "--timeout", "5"])).toMatchObject({ timed_out: false, items: [{ session, state: "idle", reply: "Plan checked." }] });
  expect(await cli(["read", "reviewer"])).toMatchObject({ session, turns: [{ user: [body], replies: ["Plan checked."] }] });
  const snapshot = readResult(await desk.call("session/subscribe", { session }), METHODS["session/subscribe"].result);
  expect(
    snapshot.mode === "snapshot" &&
      snapshot.snapshot.items.some((i) => i.body.type === "user_message" && i.body.input_id === sent.input_id && JSON.stringify(i.ext?._cove) === JSON.stringify({ from: actor })),
  ).toBe(true);
  expect(readResult(await desk.call(opMethod("session/ops"), { session }), OPS["session/ops"].result).items).toContainEqual(expect.objectContaining({ actor, method: "_cove/session/create" }));
  await f.hub.pushTimeline.idle();
  // The sender reads the result itself: the end of its work is settled without telling the person.
  expect((await f.db.query("select kind from notifications where session_id=$1 and kind='done'", [session])).count).toBe(0);
  expect((await f.db.query("select key from notification_receipts where session_id=$1", [session])).count).toBeGreaterThan(0);

  const followUp = "Inspect the file.";
  await hook("UserPromptSubmit", { prompt: followUp });
  const tool = { type: "tool_call", id: "inspect", name: "Read" };
  const result = { type: "tool_result", id: "inspect", output: "contents" };
  await appendFile(transcript, [tool, result].map((record) => JSON.stringify(record) + "\n").join(""));
  await node.bridge.fileChanged(transcript);
  await hook("Stop");
  await publishSummaries(node, f.scheduler);
  await f.wire.settled();
  expect((await cli(["read", "reviewer"])).turns).toMatchObject([{ replies: ["Plan checked."] }]);
  expect((await cli(["read", "reviewer", "--turns", "1"])).turns).toMatchObject([{ user: [followUp], replies: [] }]);
  const waited = await cli(["wait", "reviewer", "--timeout", "5"]);
  expect(waited).toMatchObject({ timed_out: false, items: [{ session, state: "idle" }] });
  expect(waited.items[0]).not.toHaveProperty("reply");

  await agentTitle("Plan review");
  expect(await listed()).toMatchObject({ title: "Plan review", title_source: "agent" });
  readResult(await desk.call("session/set_meta", { session, title: "Mine", idempotency_key: "rename-peer" }), METHODS["session/set_meta"].result);
  await agentTitle("Next plan");
  expect(await listed()).toMatchObject({ title: "Mine", title_source: "user" });
  expect((await cli(["get", "reviewer"])).session.id).toBe(session);
});

test("a peer and the device owner can rename the same session, with each change attributed in the audit log", async () => {
  const { node, cli, parent } = await start();
  const owner = peerCli(f, project);
  const session = OPS["session/create"].result.parse(await owner(["create", "--agent", probeAgent, "--name", "reviewer", "--request-id", "owner-create"])).session.id;
  await hc.waitForStart(session);
  const getByName = async () => {
    await publishSummaries(node, f.scheduler);
    await f.wire.settled();
    return (await cli(["get", "reviewer"])).session;
  };
  expect(await cli(["rename", "reviewer", "Peer review", "--request-id", "peer-rename"])).toEqual({});
  expect(await getByName()).toMatchObject({ id: session, title: "Peer review", title_source: "user" });
  expect(await owner(["rename", session, "Final review", "--request-id", "owner-rename"])).toEqual({});
  expect(await getByName()).toMatchObject({ id: session, title: "Final review", title_source: "user" });

  const actor = { kind: "agent", session: parent };
  const audit = OPS["audit/list"].result.parse(await owner(["audit", "--session", session]));
  expect(audit.items.filter((row) => row.op === "session/set_meta")).toMatchObject([
    { actor: { kind: "device", device: ids.personalDevice }, category: "configure", request_id: "owner-rename", outcome: "ok" },
    { actor, category: "configure", request_id: "peer-rename", outcome: "ok" },
  ]);
  const desk = await f.openOwner();
  const ops = readResult(await desk.call(opMethod("session/ops"), { session }), OPS["session/ops"].result);
  expect(ops.items).toContainEqual(expect.objectContaining({ actor, method: "session/set_meta" }));
});

test("CLI metadata calls can clear a user title and patch extensions while the gateway protects archived and _cove", async () => {
  const { cli, parent } = await start();
  const socket = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
  for (const patch of [{ archived: false }, { ext: { [COVE_EXT]: null } }]) {
    const result = await socket.call({ op: "session/set_meta", sessionId: parent, params: { session: "lead", ...patch } });
    expect(result).toMatchObject({ ok: false, error: { name: "forbidden" } });
  }
  const namespace = "_fixture";
  const params = { session: "lead", title: "Review", ext: { [namespace]: { kept: true } }, idempotency_key: "patch" };
  expect(await cli(["call", "session/set_meta", JSON.stringify(params)])).toEqual({});
  expect((await cli(["get"])).session).toMatchObject({ title: params.title, title_source: "user" });
  const clear = { session: "lead", title: null, idempotency_key: "clear" };
  expect(await cli(["call", "session/set_meta", JSON.stringify(clear)])).toEqual({});
  const { session } = await cli(["get"]);
  expect(session.title).toBeUndefined();
  expect(session.title_source).toBeUndefined();
  expect(session.ext).toMatchObject({ ...params.ext, [COVE_EXT]: { name: "lead" } });
});

test("peers see who requested an interrupt and who closed the archived session", async () => {
  const { node, cli, parent } = await start();
  const session = OPS["session/create"].result.parse(await cli(["create", "--name", "reviewer"])).session.id;
  await hc.waitForStart(session);
  const hook = (event: string, fields: JsonObject = {}) => node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event, session_id: session, ...fields })));
  await hook("SessionStart");
  await hook("UserPromptSubmit", { prompt: "long task" });
  hc.output(session, "working");
  await cli(["interrupt", "reviewer"]);
  await hc.waitForInput(session, "\x1b");
  await hook("Stop", { interrupted: true });
  await publishSummaries(node, f.scheduler);
  await f.wire.settled();
  const reader = await f.openOwner();
  const snapshot = readResult(await reader.call("session/subscribe", { session }), METHODS["session/subscribe"].result);
  const by = { kind: "agent", session: parent, via: "cli" };
  expect(snapshot.mode === "snapshot" && snapshot.snapshot.turns.at(-1)).toMatchObject({ status: "interrupted", interrupt: { ext: { [COVE_EXT]: { by } } } });
  await cli(["close", "reviewer"]);
  const closed = Promise.withResolvers<void>();
  const off = node.bridge.onInput((input) => {
    if (input.type === "close_session" && input.session === session) closed.resolve();
  });
  try {
    hc.exit(session);
    await closed.promise;
  } finally {
    off();
  }
  await publishSummaries(node, f.scheduler);
  await f.wire.settled();
  await f.hub.idle();
  await cli(["rename", session, "Closed review"]);
  await publishSummaries(node, f.scheduler);
  await f.wire.settled();
  const archived = readResult(await reader.call(opMethod("session/list"), { archived: true }), OPS["session/list"].result);
  expect(archived.items.find((s) => s.summary.id === session)?.summary).toMatchObject({
    title: "Closed review",
    title_source: "user",
    close: { ext: { [COVE_EXT]: { by } } },
    ext: { [COVE_EXT]: { created_by: { kind: "agent", session: parent } } },
  });
});

test("get names the current session and keys use a scoped terminal attachment with one write per request", async () => {
  const { cli, parent, node } = await start();
  const self = await cli(["get"]);
  expect(self.session.id).toBe(parent);
  const created = OPS["session/create"].result.parse(await cli(["create", "--name", "reviewer"])).session;
  expect(created.title).toBeUndefined();
  const peer = created.id;
  await hc.waitForStart(peer);
  expect((await cli(["get", "reviewer"])).session.id).toBe(peer);
  const args = ["keys", "reviewer", "yes", "enter", "up", "esc", "--request-id", "terminal-1"];
  await cli(args);
  await hc.waitForInput(peer, "yes\r\x1b[A\x1b");
  await cli(args);
  expect((await f.db.query("select op from audit_log where op='_cove/session/keys' and session_id=$1", [peer])).count).toBe(1);
  await node.bridge.onLocalInput(peer);
  const socket = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
  const links = f.hub.links;
  const received = links.received.bind(links);
  const send = links.send.bind(links);
  const nextTerminalCall = Promise.withResolvers<void>();
  let input = false;
  // The remote side has not yet returned its drop when the next terminal request departs.
  using _sent = spyOn(links, "send").mockImplementation((link, bytes) => {
    const frame = new FrameDecoder().push(bytes).frames[0];
    if (frame?.kind === FrameKind.TerminalInput) input = true;
    else if (input && frame?.kind === FrameKind.Rpc) nextTerminalCall.resolve();
    send(link, bytes);
  });
  using _replies = spyOn(links, "received").mockImplementation(async (link, bytes) => {
    const frame = new FrameDecoder().push(bytes).frames[0];
    if (frame?.kind === FrameKind.Rpc) {
      const packet = parsePacket(frame.payload);
      if (packet.ok && packet.value.kind === "single" && packet.value.message.kind === "notification" && packet.value.message.method === "terminal/input_dropped") await nextTerminalCall.promise;
    }
    await received(link, bytes);
  });
  const dropped = await socket.call({ op: "session/keys", sessionId: parent, params: { session: peer, request_id: "while-typing", keys: ["enter"] } });
  expect(dropped).toMatchObject({ ok: false, error: { name: "conflict", reason: "local_input" } });
});

test("the domain event cursor replays peer letters and the session lifecycle and filters other targets", async () => {
  const { cli, parent } = await start();
  const stop = new AbortController();
  const ready: string[] = [];
  expect(
    await runThinCli(
      ["events", "lead"],
      { nodeDir: dirname(f.paths.cliSocketFile), sessionId: parent, isTTY: false },
      {
        transport: f.unix,
        scheduler: f.scheduler,
        clock: f.clock,
        signal: stop.signal,
        writeOut(line) {
          ready.push(line);
          stop.abort();
        },
      },
    ),
  ).toBe(0);
  const begin = JSON.parse(ready[0]!);
  expect(begin.type).toBe(SESSION_EVENT_TYPES.ready);
  const child = (await cli(["create", "--name", "reviewer"])).session.id;
  const sent = await cli(["send", "reviewer", "Event sample"]);
  await f.wire.settled();
  const page = await cli(["call", "session/events", JSON.stringify({ cursor: begin.cursor, sessions: [child] })]);
  expect(page.items.some((e: JsonObject) => e.type === SESSION_EVENT_TYPES.changed && e.session === child)).toBe(true);
  expect(JSON.stringify(page.items)).toContain(sent.input_id);
  expect(page.items.every((e: JsonObject) => e.session !== parent)).toBe(true);
  const tail = await cli(["call", "session/events", JSON.stringify({ cursor: page.cursor })]);
  expect(tail.items).toEqual([]);
});

test("repeated --file uploads source bytes once per content and stages both references on the target", async () => {
  const { cli } = await start();
  const node = await openNode(true);
  await f.waitForLinks(node);
  await f.wire.settled();
  const workspaces = OPS["worktree/list"].result.parse(await cli(["worktree", "ls", "--device", ids.otherDevice]));
  const workspace = workspaces.items.find((w) => w.name === "receiver-project");
  expect(workspace).toBeDefined();
  const child = (await cli(["create", "--name", "reviewer", "--on", ids.otherDevice, "--cwd", workspace!.path])).session.id;
  await hc.waitForStart(child);
  await writeFile(join(project, "first.txt"), "one");
  await writeFile(join(project, "second.txt"), "two");
  const transcript = join(f.homeDir, ".echo", "sessions", "files.jsonl");
  await mkdir(dirname(transcript), { recursive: true });
  await writeFile(transcript, JSON.stringify({ type: "session", id: child }) + "\n");
  expect((await node.bridge.onSessionHook(child, utf8Encode(JSON.stringify({ event: "SessionStart", session_id: child, transcript_path: transcript })))).status).toBe(200);
  const args = ["send", "reviewer", "Review both", "--file", "first.txt", "--file=second.txt", "--request-id", "two-files"];
  const receipt = await cli(args);
  hc.output(child, "> ");
  await node.bridge.idle();
  const pending = (await cli(["get", child])).inputs.find((input: { id: string }) => input.id === receipt.input_id);
  const parts = pending.parts.filter((part: { type: string }) => part.type === "attachment");
  expect(parts.map((part: { name: string }) => part.name)).toEqual(["first.txt", "second.txt"]);
  const first = join(node.paths.stagedSessionDir(child), parts[0].ref);
  const second = join(node.paths.stagedSessionDir(child), parts[1].ref);
  await hc.waitForInput(child, second);
  expect(await readFile(first, "utf8")).toBe("one");
  expect(await readFile(second, "utf8")).toBe("two");
  expect((await cli(args)).input_id).toBe(receipt.input_id);
  expect((await f.db.query("select ref from file_uses where session_id=$1", [child])).count).toBe(2);
});
