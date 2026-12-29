// A fresh single-machine domain across the real CLI, hub TLS gateway, NodeRuntime, the terminal host and local Git.
// The suite is written against the terminal host interface; it runs here with the herdr-core adapter and a fake hc server.
import { expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { EventEnvelopeSchema, InitializeResultSchema, isJsonObject, type JsonObject, knownEvent, METHODS, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import * as z from "zod";
import { runThinCli } from "../../../src/cli/index.js";
import { PairingDoneSchema, SetupDoneSchema, StatusSchema } from "../../../src/hub/admin/protocol.js";
import { issueCode } from "../../../src/hub/auth/one-time.js";
import { hashSecret } from "../../../src/hub/auth/secrets.js";
import { type RunningHub, startHub } from "../../../src/hub/boot/start.js";
import { findCredential } from "../../../src/hub/db/repos/credentials.js";
import { hubDevice } from "../../../src/hub/db/repos/devices.js";
import { getJobByKey } from "../../../src/hub/db/repos/jobs.js";
import { sessionLocation } from "../../../src/hub/db/repos/session-location.js";
import { SINGLE_KEY } from "../../../src/hub/jobs/kinds.js";
import { NodeRuntime } from "../../../src/node/runtime.js";
import { ChangedParamsSchema, connectLink, HelloResultSchema, HttpErrorBodySchema, NOTIFY_EVENTS, OPS, opMethod, parseConnectLink, WatchResultSchema } from "../../../src/ops/index.js";
import { DEFAULT_MODULES } from "../../../src/ops/modules.js";
import { spkiFingerprint } from "../../../src/platform/crypto.js";
import { listenHub } from "../../../src/platform/hub-server.js";
import { createBunWsDialer, type WsDialer } from "../../../src/platform/socket.js";
import { CLI_WAIT_POLL_INTERVAL_MS, PAIRING_CODE_TTL_MS } from "../../../src/shared/constants.js";
import { createLogger } from "../../../src/shared/log.js";
import { CliPollScheduler } from "../../cli/poll-scheduler.js";
import { ids, now } from "../../contract/fixtures.js";
import { hello, initialize } from "../../contract/gateway.js";
import { openTestDatabase } from "../../db/database.js";
import { FakeClock, FakeScheduler, FakeUnixTransport } from "../../node/helpers.js";
import { INTEGRATION_TIMEOUT_MS } from "../../support/timeouts.js";
import { hubAdmin, hubSetup, LoopbackClient } from "./loopback.js";
import { changedSession, cleanupFixture, gitEnv, initRepo, notifyStream, pairOverHttp, publishSummaries, runner, unauthorized } from "./single-machine-fixtures.js";
import { fakeHerdrCoreHost, type SingleMachineHost } from "./single-machine-host.js";

const version = initialize.client.version;
const agent = "echo";
const sample = "Hello from the fresh domain.";
const replyText = "Echo: " + sample;
const branch = "open-box-smoke";
const parentName = "lead";
const childName = "helper_2";

/** The single-machine suite: everything except how the terminal host is made, so each host runs the same test. */
function singleMachineSuite(name: string, makeHost: (clock: FakeClock, scheduler: FakeScheduler) => SingleMachineHost): void {
  // Two CLI enrollments, TLS, Git and the full hub/node lifecycle took 8.2 s on one contended CPU.
  test(name, runMachine, INTEGRATION_TIMEOUT_MS);

  async function runMachine() {
    const root = await realpath(await mkdtemp(join(tmpdir(), "cove-open-box-")));
    const data = join(root, "hub");
    const home = join(root, "home");
    const nodeDir = join(root, "node");
    const database = await openTestDatabase();
    const clock = new FakeClock(Date.parse(now));
    const dateClock = { now: () => new Date(clock.now()) };
    const scheduler = new FakeScheduler(clock);
    const cliScheduler = new CliPollScheduler(new FakeClock(clock.now()));
    const unix = new FakeUnixTransport();
    const sessionCli = async (args: readonly string[], sessionId?: string, cwd = home) => {
      let stdout = "";
      let stderr = "";
      const code = await runThinCli(
        args,
        { nodeDir, cwd, isTTY: false, ...(sessionId === undefined ? {} : { sessionId }) },
        {
          transport: unix,
          clock: cliScheduler.clock,
          scheduler: cliScheduler,
          generateRequestId: () => `smoke-cli-${++counter}`,
          writeOut: (text) => {
            stdout += text;
          },
          writeErr: (text) => {
            stderr += text;
          },
        },
      );
      return { code, stdout, stderr };
    };
    const logs: string[] = [];
    const log = createLogger({ now: () => clock.now(), write: (line) => logs.push(line) });
    const admin = (command: "status" | "pair") => hubAdmin(command, data, nodeDir, version);
    const setupHub = (args: readonly string[]) => hubSetup(home, [...args, "--data", data, "--json"]);
    const machine = makeHost(clock, scheduler);
    let counter = 0;
    let hub: RunningHub | undefined;
    let node: NodeRuntime | undefined;
    let client: LoopbackClient | undefined;
    let phone: LoopbackClient | undefined;
    try {
      await mkdir(home);
      const linkedHome = join(root, "home-link");
      await symlink(home, linkedHome);
      const repo = join(home, "repo");
      await initRepo(repo);
      hub = await startHub(
        {
          dataDir: data,
          config: { listen: { hostname: "127.0.0.1", port: 0 }, addrs: [], modules: DEFAULT_MODULES, database_url: "postgres://unused.invalid/cove" },
          version,
          install: "direct",
          env: {},
          log,
        },
        {
          clock: dateClock,
          scheduler,
          newId: () => "0190a8f0-0000-7000-a000-" + (++counter).toString(16).padStart(12, "0"),
          randomBytes: (n) => new Uint8Array(n).fill(++counter % 256),
          runner,
          listen: listenHub,
          openDatabase: () => database.db,
          readNetworkHosts: () => ["192.0.2.10"], // An explicit loopback bind must not advertise this interface.
          fingerprintOf: (cert) => spkiFingerprint(utf8Encode(cert)),
          dirWritable: async () => true,
          localOffset: () => 0,
        },
      );
      const before = await admin("status");
      expect(before.code, before.stderr || before.stdout).toBe(0);
      expect(StatusSchema.parse(JSON.parse(before.stdout))).toMatchObject({ setup_done: false, online_nodes: 0, addrs: ["127.0.0.1:" + hub.port] });
      // No domain yet: both ways to get a pairing code refuse and name the command that makes one.
      const tooEarly = await admin("pair");
      expect(tooEarly.code).toBe(3);
      expect(JSON.parse(tooEarly.stdout)).toMatchObject({ ok: false, error: "setup_not_done" });
      const noDomain = connectLink({ hub_id: hub.hub.id, addrs: [...hub.hub.addrs], fingerprint: hub.hub.fingerprint, code: "cvt_before_setup" });
      await expect(pairOverHttp(noDomain, { kind: "desktop", app_version: version, device_name: "Early PC", platform: "linux", os_version: "6.0" })).rejects.toThrow(/setup_not_done/);
      const first = await setupHub(["--domain", "Cove Smoke", "--join-local", "--node-dir", nodeDir]);
      expect(first.code, first.stderr || first.stdout).toBe(0);
      const setup = SetupDoneSchema.extend({ node_join: z.literal("joined"), next_command: z.string() }).parse(JSON.parse(first.stdout));
      expect(setup).toMatchObject({ already: false, hub_id: hub.hub.id });
      expect(setup.recovery_key).toBeDefined();
      expect(setup.join_token).toBeUndefined();
      expect(setup.next_command).toContain("--hub-data-dir '" + data + "'");
      expect((await stat(hub.paths.recoveryKey)).mode & 0o777).toBe(0o600);
      expect(await getJobByKey(database.db, "backup_daily", SINGLE_KEY)).toBeDefined();

      // A code older than the ten minutes is refused by its own name, before any client row is made.
      const stale = await database.db.transaction((tx) =>
        issueCode(
          tx,
          { newId: () => "0190a8f0-0000-7000-a000-ffffffffffff", randomBytes: (n) => new Uint8Array(n).fill(7) },
          "pairing",
          PAIRING_CODE_TTL_MS,
          new Date(clock.now() - PAIRING_CODE_TTL_MS - 1000),
        ),
      );
      const staleLink = connectLink({ hub_id: hub.hub.id, addrs: [...hub.hub.addrs], fingerprint: hub.hub.fingerprint, code: stale.code });
      await expect(pairOverHttp(staleLink, { kind: "desktop", app_version: version, device_name: "Late PC", platform: "linux", os_version: "6.0" })).rejects.toThrow(/code_expired/);

      const live = Promise.withResolvers<void>();
      const pins = createBunWsDialer();
      const observed = () => {
        if (node?.control.connected && node.links.activeCount === 2 && node.store.linked) live.resolve();
      };
      const dialer: WsDialer = {
        async dial(options) {
          const conn = await pins.dial(options);
          return {
            sendText: (text) => conn.sendText(text),
            sendBinary: (bytes) => conn.sendBinary(bytes),
            close: (code, reason) => conn.close(code, reason),
            onClose: (receive) => conn.onClose(receive),
            onText: (receive) =>
              conn.onText((data) => {
                receive(data);
                observed();
              }),
            onBinary: (receive) =>
              conn.onBinary((data) => {
                receive(data);
                observed();
              }),
          };
        },
      };
      node = await NodeRuntime.create({
        nodeDir,
        hubDataDir: data,
        homeDir: home,
        worktreesDir: join(linkedHome, ".cove", "worktrees"),
        log,
        nodeVersion: version,
        clock,
        scheduler,

        random: (size) => new Uint8Array(size).fill(++counter % 256),
        wsDialer: dialer,
        unixTransport: unix,
        httpClient: {
          download: async () => {
            throw new Error("the smoke test never downloads");
          },
        },
        adapters: [echo],
        catalog: { [agent]: { id: agent, name: "Echo", binary: "echo-agent", versionArgs: ["--version"], installable: false } },
        commandRunner: {
          exec: (program, args, options) =>
            program === "git"
              ? runner.exec(program, args, { ...options, env: { ...options?.env, ...gitEnv } })
              : Promise.resolve({ exitCode: program === "echo-agent" ? 0 : 127, stdout: program === "echo-agent" ? "echo 1.0.0" : "", stderr: "" }),
        },
        readFacts: async () => ({ node_version: version, hostname: "smoke node", platform: "linux", arch: "arm64", os_version: "fixture", install: "direct" }),
        terminalHost: machine.host,
      });
      expect((await stat(node.paths.identityFile)).mode & 0o777).toBe(0o600);
      await node.start();
      await live.promise;
      await hub.app.idle();
      const device = node.control.welcome?.device_id;
      expect(device).toBe((await hubDevice(database.db))?.id);
      if (device === undefined) throw new Error("node never went online");
      const repeated = await setupHub(["--join-local", "--node-dir", nodeDir]);
      expect(repeated.code, repeated.stderr || repeated.stdout).toBe(0);
      const repeatedDone = JSON.parse(repeated.stdout);
      expect(repeatedDone).toMatchObject({ already: true, node_join: "already_joined" });
      expect(repeatedDone).not.toHaveProperty("recovery_key");
      const repeatedLink = parseConnectLink(repeatedDone.link);
      expect(repeatedLink.ok && repeatedLink.target.code).toBeUndefined();

      // The pairing code printed by setup becomes this client's credential through the real HTTP route.
      const issued = await pairOverHttp(setup.link, { kind: "desktop", app_version: version, device_name: "Test PC", platform: "linux", os_version: "6.0", hardware_id: "cove-smoke-hardware" });
      expect(issued.device_id).toBe(device);
      expect(await findCredential(database.db, hashSecret(issued.credential))).toMatchObject({ kind: "client", client_id: issued.client_id });

      client = await LoopbackClient.dial(setup.link, issued.credential);
      await client.call("initialize", initialize, InitializeResultSchema);
      const welcome = await client.call(opMethod("hello"), hello, HelloResultSchema);
      expect(welcome.client).toEqual({ id: issued.client_id, device: issued.device_id });
      // A paired client can hand out the next code for another client.
      expect((await client.call(opMethod("client/create_pairing"), { request_id: ids.secondRequest }, OPS["client/create_pairing"].result)).code).toBeString();
      const mintedPhone = await admin("pair");
      expect(mintedPhone.code, mintedPhone.stderr).toBe(0);
      const pairLink = PairingDoneSchema.parse(JSON.parse(mintedPhone.stdout)).link;
      const mobile = await pairOverHttp(pairLink, { kind: "ios", app_version: version, device_name: "smoke node", platform: "ios", os_version: "18.0" });
      phone = await LoopbackClient.dial(pairLink, mobile.credential);
      await phone.call("initialize", initialize, InitializeResultSchema);
      const mobileHello = await phone.call(opMethod("hello"), { ...hello, client: { ...hello.client, kind: "ios" } }, HelloResultSchema);
      expect(mobileHello.client.id).toBe(mobile.client_id);
      expect(mobile.device_id).not.toBe(issued.device_id);

      const devices = await client.call(opMethod("device/list"), {}, OPS["device/list"].result);
      const joined = devices.items.find((item) => item.id === device);
      expect(joined).toMatchObject({ node: { online: true }, clients: [{ id: issued.client_id }], local: true });
      if (!joined?.node?.host_id) throw new Error("no paired node host");
      const hosts = await client.call("hosts/list", {}, METHODS["hosts/list"].result);
      expect(hosts.hosts.map((entry) => entry.host)).toContainEqual({ id: joined.node.host_id, name: joined.name });
      const status = await admin("status");
      expect(status.code, status.stderr || status.stdout).toBe(0);
      const shown = StatusSchema.parse(JSON.parse(status.stdout));
      expect(shown).toMatchObject({ setup_done: true, online_nodes: 1 });
      if (shown.link === undefined) throw new Error("no link once the domain is set up");
      const shownLink = parseConnectLink(shown.link);
      expect(shownLink.ok && shownLink.target.code).toBeUndefined();

      const folders = await client.call(opMethod("fs/browse"), { device }, OPS["fs/browse"].result);
      expect(folders.path).toBe(home);
      expect(folders.items).toContainEqual({ name: "repo", is_repo: true });
      const { workspace: registered } = await client.call(opMethod("repo/add"), { device, path: repo }, OPS["repo/add"].result);
      expect(registered.worktrees_dir).toBe(join(home, ".cove", "worktrees", "repo"));
      const workspaces = await client.call(opMethod("worktree/list"), { device }, OPS["worktree/list"].result);
      expect(workspaces.items).toContainEqual(registered);
      const launched = Promise.withResolvers<boolean>();
      const stopWatchingLaunch = node.bridge.onInput((input) => {
        if (input.type === "launch_result") launched.resolve(input.ok);
      });
      const localName = joined.name;
      const missingAgent = await sessionCli(["create"], undefined, repo);
      expect(missingAgent.code).toBe(2);
      expect(JSON.parse(missingAgent.stderr).error.name).toBe("invalid_params");
      const missingDir = await sessionCli(["create", "--agent", agent, "--cwd", join(home, "absent")]);
      expect(missingDir.code).toBe(3);
      expect(JSON.parse(missingDir.stderr).error.name).toBe("not_found");
      const repoLink = join(home, "linked-repo");
      await symlink(repo, repoLink);
      // In one step: a worktree on a new branch named after it, and the session in it.
      const parent = await sessionCli(["create", "--on", localName, "--agent", agent, "--new-worktree", "--worktree", branch, "--base", "main", "--name", parentName], undefined, repoLink);
      expect(parent.code, parent.stderr).toBe(0);
      const created = OPS["session/create"].result.parse(JSON.parse(parent.stdout));
      if (created.worktree === undefined) throw new Error("no new worktree");
      const started = await machine.waitForStart(created.session.id);
      expect(started.cwd).toBe(created.worktree.path);
      expect(await launched.promise).toBe(true);
      stopWatchingLaunch();
      expect(created.worktree).toMatchObject({ name: branch, branch, path: join(home, ".cove", "worktrees", "repo", branch) });
      const session = created.session.id;
      const occupied = await phone.call(opMethod("worktree/list"), { device }, OPS["worktree/list"].result);
      expect(occupied.items.flatMap((ws) => ws.worktrees).find((wt) => wt.id === created.worktree?.id)?.live_sessions).toBe(1);
      const listedTrees = await sessionCli(["worktree", "ls", "--json"]);
      expect(listedTrees.code, listedTrees.stderr).toBe(0);
      expect(OPS["worktree/list"].result.parse(JSON.parse(listedTrees.stdout)).items).toEqual(occupied.items);
      const linkedCheckout = join(linkedHome, ".cove", "worktrees", "repo", branch);
      const removeLive = await sessionCli(["worktree", "rm", branch, "--on", localName], undefined, linkedCheckout);
      expect(JSON.parse(removeLive.stderr).error).toMatchObject({ name: "worktree_has_sessions", sessions: 1 });
      const branches = await sessionCli(["repo", "branches"], undefined, repoLink);
      expect(branches.code, branches.stderr).toBe(0);
      expect(OPS["repo/branches"].result.parse(JSON.parse(branches.stdout))).toEqual({
        items: [
          { name: "main", worktree: registered.worktrees[0]?.id },
          { name: branch, worktree: created.worktree.id },
        ],
      });
      await node.bridge.idle();

      const transcript = join(home, ".echo", "sessions", "smoke.jsonl");
      await mkdir(join(home, ".echo", "sessions"), { recursive: true });
      await writeFile(transcript, JSON.stringify({ type: "session", id: session }) + "\n");
      const hookFor = (target: string) => (event: string, more?: JsonObject) => node!.bridge.onSessionHook(target, utf8Encode(JSON.stringify({ event, session_id: target, ...more })));
      const hook = hookFor(session);
      expect((await hook("SessionStart", { transcript_path: transcript })).status).toBe(200);
      machine.output(session, "> \r\n");
      await node.bridge.idle();
      await client.call("session/subscribe", { session }, METHODS["session/subscribe"].result);
      const noSession = await sessionCli(["interrupt", "missing-session"]);
      expect(noSession.code).toBe(3);
      expect(JSON.parse(noSession.stderr)).toMatchObject({ error: { name: "not_found" } });
      const unknownCaller = await sessionCli(["send", session, sample], "unknown-caller");
      expect(unknownCaller.code).toBe(4);
      expect(JSON.parse(unknownCaller.stderr)).toMatchObject({ error: { name: "invalid_credentials" } });

      const typed = machine.waitForInput(session, sample + "\r");
      const sent = await sessionCli(["send", parentName, sample, "--request-id", "smoke-send"]);
      expect(sent.code, sent.stderr).toBe(0);
      expect(METHODS["session/prompt"].result.parse(JSON.parse(sent.stdout)).input_id).toBe(`${session}:smoke-send`);
      await typed;

      // A synthetic echo process emits the hooks and transcript it would have written after receiving the input.
      expect((await hook("UserPromptSubmit", { prompt: sample })).status).toBe(200);
      const permission = client.next((m) => {
        if (m.method !== "session/event") return false;
        const envelope = EventEnvelopeSchema.parse(m.params);
        const event = knownEvent(envelope.event);
        return envelope.session === session && event?.type === "interaction_opened" && event.interaction.answerable.includes("client");
      });
      await using notifications = await notifyStream(hub, issued.credential);
      await notifications.read("sync");
      const hookResponse = hook("PermissionRequest", { id: "smoke-permission", tool: "fixture tool" });
      const card = knownEvent(EventEnvelopeSchema.parse((await permission).params).event);
      if (card?.type !== "interaction_opened") throw new Error("no permission card");
      const posted = NOTIFY_EVENTS.posted.parse(await notifications.read("posted"));
      expect(posted).toMatchObject({ kind: "pending", interaction: card.interaction.id, occurrence: card.interaction.occurrence });
      const answered = await sessionCli(["answer", parentName, `${card.interaction.id}:${card.interaction.occurrence}`, "allow"]);
      expect(answered.code, answered.stderr).toBe(0);
      expect(await notifications.read("withdrawn")).toEqual({ ids: [posted.id] });
      const decision = await hookResponse;
      expect(decision.status).toBe(200);
      expect(decision.body === undefined ? undefined : JSON.parse(utf8Decode(decision.body))).toEqual({ decision: "allow" });

      const question = { id: "choice", mode: "single", text: "Which option?", options: [{ id: "one", label: "First" }] };
      await appendFile(transcript, JSON.stringify({ type: "question", id: "smoke-question", questions: [question] }) + "\n");
      await node.bridge.fileChanged(transcript);
      const prompt = NOTIFY_EVENTS.posted.parse(await notifications.read("posted"));
      expect(prompt.interaction).toBe("smoke-question");
      if (!prompt.interaction || !prompt.occurrence) throw new Error("missing question location");
      await phone.call(
        "interaction/respond",
        { session, interaction: prompt.interaction, occurrence: prompt.occurrence, answers: [{ question: question.id, options: ["one"] }] },
        METHODS["interaction/respond"].result,
      );
      expect(await notifications.read("withdrawn")).toEqual({ ids: [prompt.id] });
      await appendFile(transcript, JSON.stringify({ type: "answer", interaction: prompt.interaction }) + "\n");
      await node.bridge.fileChanged(transcript);

      const reply = client.next((m) => {
        if (m.method !== "session/event") return false;
        const envelope = EventEnvelopeSchema.parse(m.params);
        const event = knownEvent(envelope.event);
        return envelope.session === session && event?.type === "item_added" && event.item.body.type === "agent_message" && event.item.body.text === replyText;
      });
      await appendFile(transcript, JSON.stringify({ type: "agent", id: "reply", text: replyText }) + "\n");
      await node.bridge.fileChanged(transcript);
      expect((await hook("Stop")).status).toBe(200);
      await reply;
      await publishSummaries(node, scheduler);

      expect(NOTIFY_EVENTS.posted.parse(await notifications.read("posted"))).toMatchObject({ kind: "done", session });

      // `send --wait` follows this input to its receiving turn and prints the reply.
      const waitText = "Wait for this turn.";
      const waitReplyText = "Waited reply.";
      const waitTyped = machine.waitForInput(session, waitText);
      const waitedSend = sessionCli(["send", parentName, waitText, "--wait", "--request-id", "wait-send"]);
      await waitTyped;
      expect((await hook("UserPromptSubmit", { prompt: waitText })).status).toBe(200);
      expect(await cliScheduler.nextPoll(waitedSend)).toBe(CLI_WAIT_POLL_INTERVAL_MS);
      const waitReply = client.next((m) => {
        if (m.method !== "session/event") return false;
        const envelope = EventEnvelopeSchema.parse(m.params);
        const event = knownEvent(envelope.event);
        return envelope.session === session && event?.type === "item_added" && event.item.body.type === "agent_message" && event.item.body.text === waitReplyText;
      });
      await appendFile(transcript, JSON.stringify({ type: "agent", id: "wait-reply", text: waitReplyText }) + "\n");
      await node.bridge.fileChanged(transcript);
      await waitReply;
      expect((await hook("Stop")).status).toBe(200);
      await publishSummaries(node, scheduler);
      const waitedSendResult = await cliScheduler.finish(waitedSend);
      expect(waitedSendResult.code, waitedSendResult.stderr).toBe(0);
      expect(JSON.parse(waitedSendResult.stdout)).toMatchObject({
        input: { input_id: `${session}:wait-send`, state: "delivered" },
        wait: { session, state: "delivered", turn: "completed", reply: waitReplyText },
        timed_out: false,
      });

      // `cove wait` waits for the running turn and prints its state and reply.
      const waitCommandText = "Wait command turn.";
      const waitCommandReply = "Wait command reply.";
      expect((await hook("UserPromptSubmit", { prompt: waitCommandText })).status).toBe(200);
      await publishSummaries(node, scheduler);
      const listed = await client.call(opMethod("session/list"), {}, OPS["session/list"].result);
      expect(listed.items.find((item) => item.summary.id === session)?.summary.state.activity).toBe("working");
      const waiting = sessionCli(["wait", parentName, "--timeout", "30"]);
      expect(await cliScheduler.nextPoll(waiting)).toBe(CLI_WAIT_POLL_INTERVAL_MS);
      const waitCommandEvent = client.next((m) => {
        if (m.method !== "session/event") return false;
        const envelope = EventEnvelopeSchema.parse(m.params);
        const event = knownEvent(envelope.event);
        return envelope.session === session && event?.type === "item_added" && event.item.body.type === "agent_message" && event.item.body.text === waitCommandReply;
      });
      await appendFile(transcript, JSON.stringify({ type: "agent", id: "wait-command-reply", text: waitCommandReply }) + "\n");
      await node.bridge.fileChanged(transcript);
      await waitCommandEvent;
      expect((await hook("Stop")).status).toBe(200);
      await publishSummaries(node, scheduler);
      const waited = await cliScheduler.finish(waiting);
      expect(waited.code, waited.stderr).toBe(0);
      expect(JSON.parse(waited.stdout)).toMatchObject({ items: [{ session, state: "idle", turn: "completed", reply: waitCommandReply }], timed_out: false });

      expect((await hook("UserPromptSubmit", { prompt: "Run until interrupted." })).status).toBe(200);
      const busy = Promise.withResolvers<void>();
      const offBusy = node.bridge.onInput((input) => {
        if (input.type === "screen" && input.session === session && input.snapshot.lines.some((line) => line.includes("working"))) busy.resolve();
      });
      // The prompt stays editable during work. The status report independently authorizes Escape.
      machine.output(session, "\x1b]7501;state=working\x07working\r\n> ");
      await busy.promise;
      offBusy();

      // A plain send while the agent works is queued in the bridge; its id names the session, so `send --cancel`
      // withdraws it without being told the session again.
      const queued = await sessionCli(["send", parentName, "Queued while working."]);
      expect(queued.code, queued.stderr).toBe(0);
      const queuedReceipt = METHODS["session/prompt"].result.parse(JSON.parse(queued.stdout));
      expect(queuedReceipt.state).toBe("queued");
      expect(queuedReceipt.input_id.startsWith(`${session}:`)).toBe(true);
      const pendingInputs = async () => {
        const listed = OPS["session/list"].result.parse(JSON.parse((await sessionCli(["ls"])).stdout));
        return listed.items.find((item) => item.summary.id === session)?.summary.pending_inputs;
      };
      await publishSummaries(node, scheduler);
      expect(await pendingInputs()).toBeGreaterThan(0);
      const cancelled = await sessionCli(["send", "--cancel", queuedReceipt.input_id]);
      expect(cancelled.code, cancelled.stderr).toBe(0);
      await publishSummaries(node, scheduler);
      expect(await pendingInputs()).toBe(0);

      // `--now` requests a steer in a single write to a ready composer.
      const steered = machine.waitForInput(session, "Steer now.");
      const nowSent = await sessionCli(["send", parentName, "Steer now.", "--now"]);
      expect(nowSent.code, nowSent.stderr).toBe(0);
      expect(METHODS["session/prompt"].result.parse(JSON.parse(nowSent.stdout)).state).toBe("sending");
      await steered;

      const escaped = machine.waitForInput(session, "\x1b");
      const interrupted = await sessionCli(["interrupt", parentName]);
      expect(interrupted.code, interrupted.stderr).toBe(0);
      await escaped;
      const turnEnded = client.next((m) => {
        if (m.method !== "session/event") return false;
        const envelope = EventEnvelopeSchema.parse(m.params);
        const event = knownEvent(envelope.event);
        return envelope.session === session && event?.type === "turn_updated" && event.turn.status === "interrupted";
      });
      expect((await hook("Stop", { interrupted: true })).status).toBe(200);
      machine.output(session, "> \r\n");
      await turnEnded;

      const page = await client.call(opMethod("session/list"), {}, OPS["session/list"].result);
      if (page.cursor === undefined) throw new Error("no session cursor");
      await client.call(opMethod("watch"), { subscriptions: [{ topic: "sessions", after: page.cursor }] }, WatchResultSchema);
      if (page.items.find((item) => item.summary.id === session)?.summary.state.presence !== "live") {
        const published = client.next((m) => changedSession(m, session)?.state.presence === "live");
        await publishSummaries(node, scheduler);
        await published;
      }
      const cwd = join(created.worktree.path, "child-dir");
      await mkdir(cwd);
      if (started.sessionId === undefined) throw new Error("session terminal has no session id");
      const createChild = (key: string) => sessionCli(["create", "Second session.", "--request-id", key, "--name", childName], started.sessionId, cwd);
      const keys = ["smoke-a", "smoke-b"];
      const children = await Promise.all(keys.map(createChild));
      const winner = children.findIndex((child) => child.code === 0);
      const child = children[winner];
      const key = keys[winner];
      if (child === undefined || key === undefined) throw new Error("neither named session started");
      const duplicate = children.find((entry) => entry.code !== 0);
      if (duplicate === undefined) throw new Error("both launches took the same name");
      expect(duplicate.code, duplicate.stderr).toBe(3);
      expect(JSON.parse(duplicate.stderr).error.name).toBe("name_taken");
      expect(JSON.parse((await createChild(key)).stdout)).toEqual(JSON.parse(child.stdout));
      const { session: childSession } = OPS["session/create"].result.parse(JSON.parse(child.stdout));
      const second = childSession.id;
      expect(childSession.agent.id).toBe(agent);
      expect(childSession.ext?._cove).toMatchObject({ created_by: { kind: "agent", session }, worktree: created.worktree.id });
      expect((await machine.waitForStart(second)).cwd).toBe(cwd);
      expect((await machine.host.list()).map((terminal) => terminal.labels["cove.session"]).sort()).toEqual([session, second].sort());
      const outside = await sessionCli(["ls", "--by", "me"]);
      expect(outside.code).toBe(2);
      expect(JSON.parse(outside.stderr).error.name).toBe("invalid_params");
      const listBy = async (by: string, sessionId?: string, flags: string[] = []) => {
        const result = await sessionCli(["ls", "--by", by, "--limit", "1", ...flags], sessionId);
        expect(result.code, result.stderr).toBe(0);
        return OPS["session/list"].result.parse(JSON.parse(result.stdout));
      };
      await publishSummaries(node, scheduler);
      await client.next((m) => changedSession(m, second) !== undefined);
      const mine = await listBy("me", started.sessionId);
      expect(mine.items.map((item) => item.summary.id)).toEqual([second]);
      expect(mine.next).toBeUndefined();
      expect(mine.items[0]).toMatchObject({ device, created_by: { kind: "agent", session } });
      expect(mine.items[0]?.summary.ext?._cove).toMatchObject({ name: childName });
      expect((await listBy(parentName)).items).toEqual(mine.items);
      expect((await listBy(session)).items).toEqual(mine.items);
      expect((await listBy(second)).items).toEqual([]);
      const archivedChange = client.next((m) => changedSession(m, session)?.archived_at != null);
      const secondArchivedChange = client.next((m) => changedSession(m, second)?.archived_at != null);
      const exited = new Set<string>();
      const ended = Promise.withResolvers<void>();
      const stopWatchingExit = node.bridge.onInput((input) => {
        if (input.type !== "close_session") return;
        exited.add(input.session);
        if (exited.has(session) && exited.has(second)) ended.resolve();
      });
      const exit = machine.waitForInput(session, "/exit\r");
      const secondExit = machine.waitForInput(second, "/exit\r");
      const closed = await sessionCli(["close", parentName, childName]);
      expect(closed.code, closed.stderr).toBe(0);
      expect(JSON.parse(closed.stdout).items).toEqual([
        { session: parentName, ok: true },
        { session: childName, ok: true },
      ]);
      await exit;
      await secondExit;
      machine.exit(session);
      machine.exit(second);
      await ended.promise;
      stopWatchingExit();
      await publishSummaries(node, scheduler);
      const [firstArchivedChange, secondArchivedChangeMessage] = await Promise.all([archivedChange, secondArchivedChange]);
      const archived = await client.call(opMethod("session/list"), { archived: true }, OPS["session/list"].result);
      const firstArchivedAt = changedSession(firstArchivedChange, session)?.archived_at;
      const secondArchivedAt = changedSession(secondArchivedChangeMessage, second)?.archived_at;
      expect(firstArchivedAt).toBeString();
      expect(secondArchivedAt).toBeString();
      expect(archived.items.find((item) => item.summary.id === session)?.summary.archived_at).toBe(firstArchivedAt);
      expect(archived.items.find((item) => item.summary.id === second)?.summary.archived_at).toBe(secondArchivedAt);

      expect((await listBy(session)).items).toEqual([]);
      expect((await listBy(session, undefined, ["--all"])).items.map((item) => item.summary.id)).toEqual([second]);

      const byArchivedName = await sessionCli(["read", parentName, "--turns", "1"]);
      expect(byArchivedName.code, byArchivedName.stderr).toBe(0);
      expect(JSON.parse(byArchivedName.stdout).session).toBe(session);
      const reused = await sessionCli(["create", "--agent", agent, "--name", parentName], undefined, repo);
      expect(reused.code, reused.stderr).toBe(0);
      const newId = OPS["session/create"].result.parse(JSON.parse(reused.stdout)).session.id;
      expect(newId).not.toBe(session);
      const resumeArgs = ["resume", session, "--request-id", "resume-original"];
      const oldResume = await sessionCli(resumeArgs);
      expect(oldResume.code, oldResume.stderr).toBe(0);
      const resumed = OPS["session/resume"].result.parse(JSON.parse(oldResume.stdout));
      expect(resumed).toMatchObject({ dropped_name: parentName, session: { id: session } });
      expect(resumed.session.ext?._cove).not.toHaveProperty("name");
      expect(node.bridge.engine.session(session)?.ext?._cove).not.toHaveProperty("name");
      expect(await sessionLocation(database.db, session)).toMatchObject({ archived_at: null, name: null });
      expect(await sessionLocation(database.db, newId)).toMatchObject({ archived_at: null, name: parentName });
      expect(JSON.parse((await sessionCli(resumeArgs)).stdout)).toEqual(JSON.parse(oldResume.stdout));
      const current = await sessionCli(["read", parentName]);
      expect(JSON.parse(current.stdout).session).toBe(newId);

      // A plain directory registers as one and takes a session, but no worktree.
      const notes = join(home, "notes");
      await mkdir(notes);
      const inPlain = await sessionCli(["create", "--agent", agent], undefined, notes);
      expect(inPlain.code, inPlain.stderr).toBe(0);
      const { workspace: plain } = await client.call(opMethod("repo/add"), { device, path: notes }, OPS["repo/add"].result);
      expect(plain).toMatchObject({ kind: "dir", path: notes, worktrees: [] });
      const firstProject = await phone.call(opMethod("worktree/list"), { device, limit: 1 }, OPS["worktree/list"].result);
      if (firstProject.next === undefined) throw new Error("missing second project page");
      const nextProject = await phone.call(opMethod("worktree/list"), { device, limit: 1, after: firstProject.next }, OPS["worktree/list"].result);
      expect([...firstProject.items, ...nextProject.items].map((ws) => ws.id)).toEqual([registered.id, plain.id]);
      await phone.call(opMethod("watch"), { subscriptions: [{ topic: "worktrees", after: nextProject.cursor }] }, WatchResultSchema);
      const moved = await sessionCli(["repo", "move", plain.id, "--before", registered.id]);
      expect(moved.code, moved.stderr).toBe(0);
      const changed = await phone.next((m) => m.method === opMethod("changed") && isJsonObject(m.params) && m.params.topic === "worktrees");
      expect(ChangedParamsSchema.parse(changed.params)).toMatchObject({
        upserts: [
          { id: plain.id, position: 0 },
          { id: registered.id, position: 1 },
        ],
      });
      const reordered = await phone.call(opMethod("worktree/list"), { device }, OPS["worktree/list"].result);
      expect(reordered.items.map((ws) => [ws.id, ws.position])).toEqual([
        [plain.id, 0],
        [registered.id, 1],
      ]);
      const registry = JSON.parse(await readFile(node.paths.reposFile, "utf8"));
      expect(registry.repos.map((w: { id: string; source: string }) => [w.id, w.source])).toEqual([
        [plain.id, "discovered"],
        [registered.id, "added"],
      ]);
      const plainSession = OPS["session/create"].result.parse(JSON.parse(inPlain.stdout)).session;
      expect(plainSession.ext?._cove).not.toHaveProperty("worktree");
      expect((await machine.waitForStart(plainSession.id)).cwd).toBe(notes);
      // No branches and no worktrees there: each asks the same way, and says why.
      for (const args of [
        ["repo", "branches"],
        ["worktree", "create", "--name", "topic"],
        ["create", "--agent", agent, "--worktree", "notes"],
        ["create", "--agent", agent, "--new-worktree"],
      ]) {
        const refused = await sessionCli(args, undefined, notes);
        expect(refused.code, args.join(" ")).toBe(3);
        expect(JSON.parse(refused.stderr).error, args.join(" ")).toMatchObject({ name: "not_a_repo", message: expect.stringContaining("not a git repository") });
      }

      // The flow in `cove --skill`, run by an agent in its terminal: list the branches, make a worktree on a remote
      // one, start an agent there and wait for its turn to end.
      const origin = join(root, "origin.git");
      for (const args of [
        ["init", "--bare", "-b", "main", origin],
        ["remote", "add", "origin", origin],
        ["push", "origin", "main:fix-login"],
        ["fetch", "origin"],
      ]) {
        const out = await runner.exec("git", args, { cwd: repo, env: gitEnv });
        expect(out.exitCode, out.stderr).toBe(0);
      }
      const agentSessionId = (await machine.waitForStart(plainSession.id)).sessionId;
      if (agentSessionId === undefined) throw new Error("the plain directory's terminal has no session id");
      const asAgent = async (args: readonly string[]) => {
        const out = await sessionCli(args, agentSessionId, created.worktree?.path);
        expect(out.code, out.stderr).toBe(0);
        return JSON.parse(out.stdout);
      };
      expect(OPS["repo/branches"].result.parse(await asAgent(["repo", "branches", "--query", "login"]))).toEqual({ items: [{ name: "origin/fix-login", remote: "origin" }] });
      const { worktree: fixLogin } = OPS["worktree/create"].result.parse(await asAgent(["worktree", "create", "--name", "fix-login", "--branch", "origin/fix-login"]));
      expect(fixLogin).toMatchObject({ name: "fix-login", branch: "fix-login", path: join(home, ".cove", "worktrees", "repo", "fix-login") });
      const task = "修好登录后的跳转";
      const { session: login } = OPS["session/create"].result.parse(await asAgent(["create", task, "--worktree", "fix-login", "--name", "login"]));
      expect(login.ext?._cove).toMatchObject({ created_by: { kind: "agent", session: plainSession.id }, worktree: fixLogin.id });
      expect((await machine.waitForStart(login.id)).cwd).toBe(fixLogin.path);
      const loginTranscript = join(home, ".echo", "sessions", "login.jsonl");
      await writeFile(loginTranscript, JSON.stringify({ type: "session", id: login.id }) + "\n");
      const loginHook = hookFor(login.id);
      expect((await loginHook("SessionStart", { transcript_path: loginTranscript })).status).toBe(200);
      const taskTyped = machine.waitForInput(login.id, task);
      machine.output(login.id, "> \r\n");
      await taskTyped;
      await client.call("session/subscribe", { session: login.id }, METHODS["session/subscribe"].result);
      expect((await loginHook("UserPromptSubmit", { prompt: task })).status).toBe(200);
      await publishSummaries(node, scheduler);
      const loginWait = sessionCli(["wait", "login", "--timeout", "30"], agentSessionId);
      expect(await cliScheduler.nextPoll(loginWait)).toBe(CLI_WAIT_POLL_INTERVAL_MS);
      const loginReplyText = "Fixed the redirect.";
      const loginReply = client.next((m) => {
        if (m.method !== "session/event") return false;
        const envelope = EventEnvelopeSchema.parse(m.params);
        const event = knownEvent(envelope.event);
        return envelope.session === login.id && event?.type === "item_added" && event.item.body.type === "agent_message" && event.item.body.text === loginReplyText;
      });
      await appendFile(loginTranscript, JSON.stringify({ type: "agent", id: "login-reply", text: loginReplyText }) + "\n");
      await node.bridge.fileChanged(loginTranscript);
      await loginReply;
      expect((await loginHook("Stop")).status).toBe(200);
      await publishSummaries(node, scheduler);
      const loginWaited = await cliScheduler.finish(loginWait);
      expect(loginWaited.code, loginWaited.stderr).toBe(0);
      expect(JSON.parse(loginWaited.stdout)).toMatchObject({ items: [{ session: login.id, state: "idle", turn: "completed", reply: loginReplyText }], timed_out: false });

      // Unpairing the phone: its connection is closed with the reason, and its credential no longer connects.
      const closing = phone.next((m) => m.method === opMethod("connection/closing") && isJsonObject(m.params) && m.params.reason === "credential_revoked");
      await client.call(opMethod("client/revoke"), { client: mobile.client_id }, OPS["client/revoke"].result);
      await closing;
      expect((await phone.closed).reason).toBe("credential_revoked");
      await expect(LoopbackClient.dial(pairLink, mobile.credential)).rejects.toThrow("(401)");
      const refused = await unauthorized(hub, mobile.credential);
      expect(refused.status).toBe(401);
      expect(HttpErrorBodySchema.parse(refused.body).error.name).toBe("credential_revoked");
      // The desktop client and the node stay connected.
      expect((await client.call(opMethod("domain/get"), {}, OPS["domain/get"].result)).domain.name).toBe("Cove Smoke");
      expect(node.control.connected).toBe(true);
      const secretText = [...logs, before.stdout, status.stdout, repeated.stdout].join("\n");
      for (const secret of [issued.credential, mobile.credential, setup.recovery_key, node.identity.current?.credential]) {
        if (secret !== undefined) expect(secretText).not.toContain(secret);
      }
      expect(await readFile(join(created.worktree.path, ".git"), "utf8")).toStartWith("gitdir: ");
    } finally {
      phone?.socket.close();
      client?.socket.close();
      await cleanupFixture([() => node?.stop(), () => machine.dispose(), () => hub?.stop(), () => database.close(), () => rm(root, { recursive: true, force: true })]);
    }
  }
}

singleMachineSuite("new hub, CLI setup and local enrollment, paired clients, CLI conversation, archive and unpair (herdr-core)", fakeHerdrCoreHost);
