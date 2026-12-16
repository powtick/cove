/**
 * Lifecycle and everything around it: creating, resuming, closing,
 * adopting, importing, forking, rewinding, restart recovery, settings,
 * commands, actions, the original of cut texts, and the plain shell.
 */
import { type AgentDefinition, manifestOf, manifestStatus, parseAgentVersion } from "@agent-bridge/adapter";
import {
  type InputReceipt,
  type Item,
  type JsonValue,
  parseJson,
  rawRecordText,
  type Session,
  type SessionSnapshot,
  type SessionSummary,
  utf8Encode,
  type WithheldCapability,
} from "@agent-bridge/protocol";

import { field } from "../world.js";
import { type CapabilityCase, check, define, equal, text } from "./case.js";

/** A tested version of the agent, and a version inside its supported range that nobody tested (the last part counted up). */
function versionsOf(agent: AgentDefinition): { tested: string; untested: string } | undefined {
  const manifest = manifestOf(agent, "terminal");
  const tested = manifest.tested?.[0];
  const parsed = tested === undefined ? undefined : parseAgentVersion(tested);
  if (tested === undefined || !parsed) return undefined;
  for (let n = 1; n <= 1000; n++) {
    const untested = [...parsed.parts.slice(0, -1), parsed.parts.at(-1)! + n].join(".");
    if (manifestStatus(manifest, untested) === "untested") return { tested, untested };
  }
  return undefined;
}

export const lifecycleCases: CapabilityCase[] = [
  define({
    card: "bridge.lifecycle@1",
    title: "create: one launch per idempotency key, ext on the session and the launch, the first input waits for the agent",
    needs: ["deliver", "ready"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const phone = await world.connect("phone");
      const agents = phone.engine.initialized?.capabilities["bridge.lifecycle@1"] as { agents: { id: string; support?: string }[] };
      check(
        agents.agents.some((a) => a.id === script.agent.id && a.support !== undefined),
        "the agent can be created, with its support level",
      );
      const params = {
        agent: script.agent.id,
        idempotency_key: "k1",
        title: "Review",
        title_source: "user",
        ext: { _app: { task: 7 } },
        first_input: { input_id: "first", parts: text("start"), ext: { _app: { by: "bot" } } },
      };
      const created = (await phone.call("session/create", params)) as { session: Session; first_input?: InputReceipt };
      const again = (await phone.call("session/create", params)) as { session: Session };
      equal(again.session.id, created.session.id, "the same session for the same key");
      equal([again.session.title, again.session.title_source], ["Review", "user"], "the retry returns the user title");
      equal(world.launches.length, 1, "launched once");
      equal(world.launches[0]!.ext, { _app: { task: 7 } }, "ext went with the launch");
      equal(created.first_input?.state, "queued", "the first input waits");
      const snapshot = await phone.subscribe(created.session.id);
      equal([snapshot.session.title, snapshot.session.title_source], ["Review", "user"], "the user title is part of the new session");
      equal(snapshot.session.ext, { _app: { task: 7 } }, "ext on the session");
      equal(snapshot.session.origin?.kind, "new", "origin");
      check(!world.typed(created.session.id).includes("start"), "nothing typed before the agent is up");
      // The agent comes up idle: the first input is typed.
      await script.ready!(world, created.session.id);
      check(world.typed(created.session.id).includes("start"), "the first input was typed");
    },
  }),

  define({
    card: "bridge.lifecycle@1",
    title: "with hook_url set, every launch delivers the hooks for that launch: the URL and the hook token in the launch request",
    run: async (ctx) => {
      const { script } = ctx;
      const url = "http://localhost:7777/hooks";
      const world = ctx.world.another({ config: { hook_url: url, lifecycle: { agents: [{ id: script.agent.id }] } } });
      const phone = await world.connect("phone");
      await phone.call("session/create", { agent: script.agent.id, idempotency_key: "k" });
      equal(
        world.launches.map((l) => [l.mode, l.request.hooks]),
        [["new", { url, token: world.token }]],
        "hooks in the request",
      );
      const plain = ctx.world.another({ config: { lifecycle: { agents: [{ id: script.agent.id }] } } });
      await (await plain.connect("phone")).call("session/create", { agent: script.agent.id, idempotency_key: "k" });
      equal(
        plain.launches.map((l) => l.request.hooks),
        [undefined],
        "none without hook_url",
      );
    },
  }),

  define({
    card: "bridge.lifecycle@1",
    title: "external_auth lets session/create proceed past auth_required while still refusing other unavailability reasons",
    run: async (ctx) => {
      const { script } = ctx;
      // 1. Agent installed but only missing local login, with external_auth advertised.
      const authOnly = ctx.world.another({
        config: { lifecycle: { agents: [{ id: script.agent.id, external_auth: true, unavailable: { reasons: ["auth_required"] } }] } },
      });
      const phone = await authOnly.connect("phone");
      const advertised = ((phone.engine.initialized?.capabilities["bridge.lifecycle@1"] as { agents: { id: string; external_auth?: boolean }[] } | undefined)?.agents ?? []).find(
        (a) => a.id === script.agent.id,
      );
      equal(advertised?.external_auth, true, "external_auth advertised in bridge.lifecycle@1");
      equal(await phone.fails("session/create", { agent: script.agent.id, idempotency_key: "k-default" }), "launch_failed", "default create still refused on auth_required");
      const created = (await phone.call("session/create", { agent: script.agent.id, idempotency_key: "k-ext", external_auth: true })) as { session: Session };
      check(Boolean(created.session.id), "create with external_auth succeeds");
      equal(
        authOnly.launches.map((l) => l.external_auth),
        [true],
        "external_auth passed to launch",
      );

      // 2. Non-auth unavailability reasons (not_installed, hook_missing, empty-reasons block) are still refused.
      for (const unavailable of [
        { reasons: ["not_installed"] },
        { reasons: ["not_installed", "auth_required"] },
        { reasons: ["hook_missing", "auth_required"] },
        { reasons: [], message: "maintenance" },
      ]) {
        const blocked = ctx.world.another({
          config: { lifecycle: { agents: [{ id: script.agent.id, external_auth: true, unavailable }] } },
        });
        const c = await blocked.connect("phone");
        equal(
          await c.fails("session/create", { agent: script.agent.id, idempotency_key: "k-blocked", external_auth: true }),
          "launch_failed",
          `refused for ${unavailable.reasons.join("+") || "message"}`,
        );
        equal(blocked.launches.length, 0, "not launched when blocked");
      }

      // 3. Agent that does not declare external_auth refuses external_auth: true with invalid_params.
      const localOnly = ctx.world.another({
        config: { lifecycle: { agents: [{ id: script.agent.id, unavailable: { reasons: ["auth_required"] } }] } },
      });
      const cLocal = await localOnly.connect("phone");
      equal(await cLocal.fails("session/create", { agent: script.agent.id, idempotency_key: "k-no-cap", external_auth: true }), "invalid_params", "refused without capability");

      // 4. Available agent with external_auth also accepts external_auth: true and passes it to launch.
      const ready = ctx.world.another({
        config: { lifecycle: { agents: [{ id: script.agent.id, external_auth: true }] } },
      });
      const cReady = await ready.connect("phone");
      await cReady.call("session/create", { agent: script.agent.id, idempotency_key: "k-ready", external_auth: true });
      equal(
        ready.launches.map((l) => l.external_auth),
        [true],
        "external_auth passed when already locally signed in",
      );
    },
  }),

  define({
    card: "bridge.lifecycle@1",
    title: "a launch that fails leaves the session exited and its first input failed",
    run: async (ctx) => {
      const { script } = ctx;
      const world = ctx.world.another({ config: { lifecycle: { agents: [{ id: script.agent.id }] } }, launch: () => ({ ok: false, reason: "no such program" }) });
      const phone = await world.connect("phone");
      const params = { agent: script.agent.id, idempotency_key: "k", first_input: { input_id: "f", parts: text("hi") } };
      equal(await phone.fails("session/create", params), "launch_failed", "the product's startup failure is the RPC error");
      const snapshot = await phone.subscribe(world.launches[0]!.session);
      equal(snapshot.session.state.presence, "exited", "exited");
      const failed = world.store.sessions().length > 0;
      check(failed, "stored");
      const events = world.notices.flatMap((n) => (n.kind === "event" && n.event.type === "input_updated" ? [(n.event as { input: { state: string; error?: { name: string } } }).input] : []));
      equal([events.at(-1)?.state, events.at(-1)?.error?.name], ["failed", "launch_failed"], "the first input failed");
      equal(await phone.fails("session/create", params), "launch_failed", "the same key may retry a definite failure");
      equal(world.launches.length, 2, "a fresh launch was attempted");
    },
  }),

  define({
    card: "bridge.lifecycle@1",
    title: "resume: already_live while running; after the process ended the same session id gets a new run",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      // An agent that makes its own session only with the first prompt gets one.
      if (phone.snapshot(session).session.native === undefined && script.deliver) {
        await script.deliver(world, session, "hello");
        if (script.endTurn) await script.endTurn(world, session);
      }
      equal(await phone.fails("session/resume", { session, idempotency_key: "r1" }), "already_live", "running");
      const run = phone.snapshot(session).session.run?.id;
      await world.bridge.closeSession(session, "exited");
      await world.settle();
      equal([phone.snapshot(session).session.state.presence, phone.snapshot(session).session.resumable], ["exited", true], "exited, resumable");
      const resumed = (await phone.call("session/resume", { session, idempotency_key: "r2", ext: { _app: 1 } })) as { session: Session };
      equal(resumed.session.id, session, "same session id");
      equal(world.launches.at(-1)?.mode, "resume", "launched to resume");
      check(phone.snapshot(session).session.run?.id !== run && phone.snapshot(session).session.state.presence === "live", "a new run");
    },
  }),

  define({
    card: "bridge.lifecycle@1",
    title: "close: detach stops bridging; terminate types the exit and stops the process if it does not end",
    run: async (ctx) => {
      const { world, script } = ctx;
      const a = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(a);
      await phone.call("session/close", { session: a, mode: "terminate" });
      check(world.typed(a).includes("/exit"), "the exit was typed");
      await world.advance(11_000);
      equal(world.stops, [a], "stopped after the timeout");
      const b = await script.start(world);
      await phone.subscribe(b);
      await phone.call("session/close", { session: b, mode: "detach" });
      equal(phone.snapshot(b).session.state.presence, "detached", "detached");
    },
  }),

  define({
    card: "bridge.terminal_takeover@1",
    title: "a product attaches the matching live terminal once and keeps the external session and history",
    needs: ["external"],
    run: async (ctx) => {
      const { script } = ctx;
      const world = ctx.world.another({ config: { terminal_takeover: true } });
      const phone = await world.connect("phone");
      check(Object.hasOwn(phone.engine.initialized!.capabilities, "bridge.terminal_takeover@1"), "offered by this product");
      const session = await script.external!(world);
      const observed = await phone.subscribe(session);
      const native = observed.session.native!.id;
      const attached = { native_id: native, run: "user-run", terminal: { writable: true as const, cols: 80, rows: 24, screen: true }, ext: { _app: { source: "terminal" } } };
      await world.bridge.sessionFacts(session, { agent_version: manifestOf(script.agent, "terminal").tested?.[0] });
      await world.bridge.takeOverTerminal(session, { ...attached, native_id: "other" });
      check(!world.bridge.engine.session(session)?.run?.writable, "a different native session cannot grant access");
      await world.bridge.takeOverTerminal(session, attached);
      await world.bridge.takeOverTerminal(session, attached);
      await world.settle();
      const after = phone.snapshot(session);
      equal([after.session.id, after.session.native?.id, after.session.origin?.kind], [session, native, "external"], "same session");
      equal([after.session.run?.id, after.session.run?.writable, after.session.ext], ["user-run", true, attached.ext], "attached in place");
      check(Object.hasOwn(after.session.capabilities, "session.prompt@1"), "writable under the version policy");
      equal(
        after.items.map((item) => item.id),
        observed.items.map((item) => item.id),
        "history retained",
      );
      equal(world.launches.length, 0, "no launch");
      const next = world.restart();
      await next.open({
        id: session,
        agent: script.agent.id,
        source: "terminal",
        native_id: native,
        external: true,
        terminal: { ...attached.terminal, writable: false },
        reattach: { run: attached.run },
      });
      await next.bridge.takeOverTerminal(session, { ...attached, ext: { _app: { source: "default" }, _device: { active: true } } });
      equal(next.bridge.engine.session(session)?.ext, { ...attached.ext, _device: { active: true } }, "reattach preserves the saved namespace");
    },
  }),

  define({
    card: "session.adopt@1",
    title: "an observed session is adopted only once its process ended: already_live before, then the same id gets a writable run and ext goes with the launch",
    needs: ["external"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.external!(world);
      const phone = await world.connect("phone");
      const observed = await phone.subscribe(session);
      equal(observed.session.origin?.kind, "external", "origin");
      check(!Object.hasOwn(observed.session.capabilities, "session.prompt@1"), "read-only while observed");
      equal([observed.session.agent.version, observed.session.agent.support], [undefined, "untested"], "a version nobody told the bridge");
      const reasons = observed.session.withheld?.find((w) => w.capability === "session.prompt@1")?.reasons;
      check(reasons?.includes("version_unknown") && !reasons.includes("untested_version"), `unknown version while observed: ${JSON.stringify(reasons)}`);
      equal(await phone.fails("session/adopt", { session, idempotency_key: "a0" }), "already_live", "its process may still run");
      equal(world.launches.length, 0, "nothing launched");
      const own = await script.start(world);
      equal(await phone.fails("session/adopt", { session: own, idempotency_key: "a1" }), "invalid_target", "only external sessions are adopted");
      // The product sees the user's process end.
      await world.bridge.closeSession(session);
      await world.settle();
      equal([phone.snapshot(session).session.state.presence, phone.snapshot(session).session.resumable], ["exited", true], "exited, resumable");
      const params = { session, idempotency_key: "a2", ext: { _app: { by: "phone" } } };
      const adopted = (await phone.call("session/adopt", params)) as { session: Session };
      const again = (await phone.call("session/adopt", params)) as { session: Session };
      equal([adopted.session.id, again.session.id], [session, session], "the same session id, for a retry too");
      equal(
        world.launches.map((l) => [l.session, l.mode, l.ext]),
        [[session, "resume", { _app: { by: "phone" } }]],
        "launched once to resume, with ext",
      );
      const after = phone.snapshot(session).session;
      check(after.state.presence === "live" && after.run?.writable === true, `a new writable run: ${JSON.stringify([after.state.presence, after.run])}`);
      // The new process is the version installed here (bridge.lifecycle@1's agents), so it is no longer untested.
      const installed = (phone.engine.initialized!.capabilities["bridge.lifecycle@1"] as { agents: { id: string; version?: string }[] }).agents.find((a) => a.id === script.agent.id)?.version;
      equal([after.agent.version, after.agent.support], [installed, "supported"], "the installed version");
      check(Object.hasOwn(after.capabilities, "session.prompt@1") && Object.hasOwn(after.capabilities, "terminal.input@1"), "writable from now on");
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts: text("go on") })) as InputReceipt;
      check(receipt.state === "queued" || receipt.state === "sending", `a prompt is taken: ${receipt.state}`);
      if (script.ready) {
        // The new process's terminal is the bridge's: once the agent is up, the prompt is typed into it.
        await script.ready(world, session);
        check(world.typed(session).includes("go on"), "the prompt was typed into the adopted run");
      }
      equal(await phone.fails("session/adopt", { session, idempotency_key: "a3" }), "already_live", "adopted and running");
    },
  }),

  define({
    card: "protocol",
    title: "a session the bridge only observes is live while its hooks arrive, with the activity they show; when they stay away its presence cannot be told",
    needs: ["external", "deliver", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.external!(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const state = () => phone.snapshot(session).session.state;
      equal(state().presence, "live", "its hooks arrive");
      await script.deliver!(world, session, "started at the terminal");
      equal([state().presence, state().activity], ["live", "working"], "working, as its hooks say");
      await world.advance(31 * 60_000);
      equal([state().presence, state().activity, state().fresh], ["unknown", "unknown", false], "silent for longer than stale_after_ms");
      await script.endTurn!(world, session);
      equal([state().presence, state().activity, state().fresh], ["live", "idle", true], "back once a hook arrives");
    },
  }),

  define({
    card: "session.commands@1",
    title: "Session.commands: the built-in commands, the command files where the agent keeps them, and the commands its records name",
    needs: ["commandFile", "skill"],
    run: async (ctx) => {
      const { world, script } = ctx;
      await script.commandFile!(world, "deploy", "Deploy the app");
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const names = () => (phone.snapshot(session).session.commands ?? []).map((c) => c.name);
      const builtin = names().filter((n) => n !== "deploy");
      check(builtin.length > 0, "built-in commands are listed");
      equal(phone.snapshot(session).session.commands?.find((c) => c.name === "deploy")?.description, "Deploy the app", "the command file, parsed");
      await script.skill!(world, session, "summarize");
      equal(names(), [...builtin, "deploy", "summarize"], "joined by the command the records name");
      const receipt = (await phone.call("session/command", { session, input_id: "c1", name: "deploy", args: "now" })) as InputReceipt;
      equal(receipt.state, "sending", "a command from a file runs like the others");
      check(world.typed(session).includes("/deploy now"), "typed");
      // A new bridge on the same store and files: the same commands.
      const second = world.restart({ adapters: [script.agent] });
      await second.open({ id: session, agent: script.agent.id, agent_version: "1.0.0", terminal: { writable: true, cols: 80, rows: 24 }, reattach: { run: "run-1" } });
      const tablet = await second.connect("tablet");
      equal(
        ((await tablet.subscribe(session)).session.commands ?? []).map((c) => c.name),
        [...builtin, "deploy", "summarize"],
        "after a restart",
      );
    },
  }),

  define({
    card: "bridge.import@1",
    title: "limit and since narrow the import: files beyond the limit are skipped, not read; sessions without activity after since are skipped",
    needs: ["history"],
    run: async (ctx) => {
      const { world, script } = ctx;
      for (const n of [1, 2, 3]) await script.history!(world, `l-${n}`, `answer ${n}`);
      const phone = await world.connect("phone");
      equal(await phone.call("sessions/import", { limit: 1 }), { imported: 1, skipped: 2 }, "one imported, the other two counted as skipped");
      equal(await phone.call("sessions/import", { since: "2030-01-01T00:00:00.000Z" }), { imported: 0, skipped: 3 }, "nothing active after since");
      equal(await phone.call("sessions/import", { since: "2020-01-01T00:00:00.000Z" }), { imported: 2, skipped: 1 }, "the rest, active after since");
    },
  }),

  define({
    card: "bridge.import@1",
    title: "imported sessions are listed cold and read on first open, with the same timeline as following the file live; a session imported or followed already is skipped",
    needs: ["history", "reply"],
    run: async (ctx) => {
      const { world, script } = ctx;
      // A session the bridge follows already, with its record file.
      const live = await script.start(world);
      await script.reply!(world, live, "live answer");
      const first = await script.history!(world, "h-1", "answer one");
      await script.history!(world, "h-2", "answer two");
      const phone = await world.connect("phone");
      const offered = phone.engine.initialized?.capabilities["bridge.import@1"] as { agents?: string[] } | undefined;
      check(offered?.agents?.includes(script.agent.id), `offered for ${script.agent.id}: ${JSON.stringify(offered)}`);
      equal(await phone.call("sessions/import", { limit: 1 }), { imported: 1, skipped: 2 }, "limit: the followed session and the file beyond the limit are skipped");
      equal(await phone.call("sessions/import", {}), { imported: 1, skipped: 2 }, "the rest; the followed session and the one imported before are skipped");
      equal(await phone.call("sessions/import", {}), { imported: 0, skipped: 3 }, "importing again imports nothing");
      await world.advance(300);
      const listed = ((await phone.call("sessions/list", {})) as { sessions: SessionSummary[] }).sessions.filter((s) => s.origin?.kind === "imported");
      equal(
        listed.map((s) => s.state.presence),
        ["detached", "detached"],
        "listed, cold",
      );
      let id: string | undefined;
      for (const s of listed) {
        // Not read before the first open: only the marker naming the file is stored.
        const raw = await world.store.readRaw(s.id);
        equal(
          raw.map((r) => [r.channel, r.label]),
          [["transcript", "imported"]],
          "only the marker",
        );
        const data = parseJson(rawRecordText(raw[0]!) ?? "");
        if (data.ok && field(data.value as JsonValue, "path") === first) id = s.id;
      }
      check(id !== undefined, "the marker names the file");
      const opened = await phone.subscribe(id!);
      equal(opened.session.resumable, true, "resumable");
      check(
        opened.items.some((i) => i.body.type === "agent_message" && (i.body as { text: string }).text === "answer one"),
        "the timeline comes from the file",
      );
      // The same file followed live by another bridge.
      const other = ctx.world.another();
      other.files.set(first, world.files.get(first)!);
      await other.open({ id: "00000000-0000-7000-8000-0000000000ff", agent: script.agent.id, native_id: "h-1", transcript_path: first });
      const followed = await (await other.connect("viewer")).subscribe("00000000-0000-7000-8000-0000000000ff");
      const timeline = (s: SessionSnapshot) => [s.turns.map((t) => t.id), s.items.map((i) => [i.id, i.turn, i.body])];
      equal(timeline(opened), timeline(followed), "the same timeline as following the file live");
    },
  }),

  define({
    card: "session.fork@1",
    title: "a preview, then a new session that points back to the original; a stale preview does nothing",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "one");
      await script.reply!(world, session, "1");
      await script.endTurn!(world, session);
      const preview = (await phone.call("session/fork", { session, preview: true })) as { token: string; turns: number };
      equal(preview.turns, 1, "turns kept");
      const forked = (await phone.call("session/fork", { session, token: preview.token, idempotency_key: "f", ext: { _app: "x" } })) as { session: Session };
      equal([forked.session.origin?.kind, forked.session.origin?.from_session, forked.session.ext], ["fork", session, { _app: "x" }], "origin and ext");
      equal(world.launches.at(-1)?.mode, "fork", "launched as a fork");
      const second = (await phone.call("session/fork", { session, preview: true })) as { token: string };
      await script.deliver!(world, session, "two");
      equal(await phone.fails("session/fork", { session, token: second.token, idempotency_key: "g" }), "preview_stale", "stale preview");
    },
  }),

  define({
    card: "session.fork@1",
    title: "the new session's timeline starts with the turns up to the fork point, read from the agent's records; the original keeps its own",
    needs: ["deliver", "reply", "endTurn", "forkStarted"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      for (const n of [1, 2]) {
        await script.deliver!(world, session, `q${n}`);
        await script.reply!(world, session, `a${n}`);
        await script.endTurn!(world, session);
      }
      const before = phone.snapshot(session);
      const preview = (await phone.call("session/fork", { session, preview: true })) as { token: string; turns: number };
      const forked = (await phone.call("session/fork", { session, token: preview.token, idempotency_key: "f" })) as { session: Session };
      const id = forked.session.id;
      await script.forkStarted!(world, session, id);
      await world.settle();
      const fork = await phone.subscribe(id);
      const said = (s: SessionSnapshot, type: "user_message" | "agent_message") => s.items.filter((i) => i.body.type === type).map((i) => (i.body as { text: string }).text);
      equal(fork.turns.length, preview.turns, "as many turns as the preview kept");
      equal(
        [said(fork, "user_message"), said(fork, "agent_message")],
        [
          ["q1", "q2"],
          ["a1", "a2"],
        ],
        "the turns before the fork point, as the agent recorded them",
      );
      check(
        fork.turns.every((t) => t.status === "completed"),
        `ended as they did: ${JSON.stringify(fork.turns.map((t) => t.status))}`,
      );
      // Its own turns follow them.
      await script.deliver!(world, id, "q3");
      await script.reply!(world, id, "a3");
      await script.endTurn!(world, id);
      equal(said(phone.snapshot(id), "user_message"), ["q1", "q2", "q3"], "the fork's own turn after them");
      equal([said(phone.snapshot(session), "user_message"), phone.snapshot(session).turns.length], [said(before, "user_message"), before.turns.length], "the original is unchanged");
    },
  }),

  define({
    card: "session.rewind@1",
    title: "while the agent works, a rewind is refused with not_idle and the session's state, and nothing is typed",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "q1");
      await script.reply!(world, session, "a1");
      await script.endTurn!(world, session);
      await script.deliver!(world, session, "q2");
      const first = phone.snapshot(session).turns[0]!.id;
      const preview = (await phone.call("session/rewind", { session, to: first, preview: true })) as { token: string };
      const typed = world.typed(session);
      const answer = await phone.request("session/rewind", { session, token: preview.token, idempotency_key: "busy" });
      check(!answer.ok && answer.error.data?.name === "not_idle", `refused: ${JSON.stringify(answer)}`);
      equal((answer.ok ? undefined : (answer.error.data?.current as { activity?: string } | undefined))?.activity, "working", "with the session's state");
      equal(world.typed(session), typed, "nothing typed");
    },
  }),

  define({
    card: "session.fork@1",
    title: "from an earlier turn: the fork's new process first goes back to the fork point, then gets the first input",
    needs: ["deliver", "reply", "endTurn", "ready"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const params = script.agent.capabilities?.["session.fork@1"]?.params as { at_turn?: boolean } | undefined;
      check(params?.at_turn === true, "the agent forks from an earlier turn (at_turn)");
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      for (const n of [1, 2]) {
        await script.deliver!(world, session, `q${n}`);
        await script.reply!(world, session, `a${n}`);
        await script.endTurn!(world, session);
      }
      const first = phone.snapshot(session).turns[0]!.id;
      const preview = (await phone.call("session/fork", { session, at: first, preview: true })) as { token: string; turns: number };
      equal(preview.turns, 1, "turns kept");
      const forked = (await phone.call("session/fork", { session, token: preview.token, idempotency_key: "f1", first_input: { input_id: "again", parts: text("once more") } })) as { session: Session };
      equal(world.launches.at(-1)?.mode, "fork", "launched as a fork");
      const id = forked.session.id;
      equal(world.typed(id), "", "nothing typed before the new agent is up");
      await script.ready!(world, id);
      if (script.takeRewind) await script.takeRewind(world, id, "q2");
      const typed = world.typed(id);
      check(typed.includes("once more"), `the first input was sent: ${JSON.stringify(typed)}`);
      check(typed.indexOf("once more") > 0, "after going back to the fork point");
      // The new session's records say the rewind was done (for decoders whose agent shows it only with the next message).
      const done = (await world.store.readRaw(id))
        .filter((r) => r.channel === "input" && r.label === "rewind")
        .map((r) => parseJson(rawRecordText(r) ?? ""))
        .find((d) => d.ok && field(d.value as JsonValue, "action") === "done");
      check(done !== undefined, "the finished rewind is recorded in the new session");
    },
  }),

  define({
    card: "session.rewind@1",
    title: "a rewind in the agent starts a new epoch without the removed turns; subscribers are told to subscribe again",
    needs: ["deliver", "reply", "endTurn", "rewind"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      for (const n of [1, 2, 3]) {
        await script.deliver!(world, session, `q${n}`);
        await script.reply!(world, session, `a${n}`);
        await script.endTurn!(world, session);
      }
      const before: SessionSnapshot = phone.snapshot(session);
      const second = before.turns[1]!.id;
      const preview = (await phone.call("session/rewind", { session, to: second, preview: true })) as { token: string; turns: string[] };
      equal(preview.turns.length, 2, "two turns would go");
      await script.rewind!(world, session, second);
      const resets = phone.of("resync");
      equal(
        resets.map((r) => r.reason),
        ["rewound"],
        "told to subscribe again",
      );
      const after = await phone.subscribe(session);
      check(after.cursor.epoch === before.cursor.epoch + 1, "a new epoch");
      equal(
        after.items.filter((i: Item) => i.body.type === "user_message").map((i) => (i.body as { text: string }).text),
        ["q1"],
        "only the first turn is left",
      );
      equal(await phone.fails("session/rewind", { session, token: preview.token, idempotency_key: "x" }), "preview_stale", "the old preview is stale");
    },
  }),

  define({
    reopens: true,
    card: "protocol",
    title: "after a restart a session is loaded from the store: state not fresh, inputs being sent become unknown",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "q1");
      await script.reply!(world, session, "a1");
      await script.endTurn!(world, session);
      await phone.call("session/prompt", { session, input_id: "in-1", parts: text("pending") });
      // A new bridge on the same store.
      const second = world.restart({ adapters: [script.agent] });
      await second.open({ id: session, agent: script.agent.id, agent_version: "1.0.0", terminal: { writable: true, cols: 80, rows: 24 }, reattach: { run: "run-1" } });
      const tablet = await second.connect("tablet");
      const snapshot = await tablet.subscribe(session);
      equal(snapshot.session.state.fresh, false, "not fresh");
      equal(
        snapshot.inputs.map((i) => [i.id, i.state]),
        [["in-1", "unknown"]],
        "unknown",
      );
      equal(
        snapshot.items.filter((i) => i.body.type === "user_message").map((i) => (i.body as { text: string }).text),
        ["q1"],
        "history",
      );
    },
  }),

  define({
    card: "protocol",
    title:
      "an agent version nobody tested is bridged read-only: what writes to or starts the agent (a fork) is withheld as untested_version, a diagnostic says why, prompts are refused; under strict_tested_only the whole session is refused",
    applies: (script) => (versionsOf(script.agent) ? undefined : `${script.agent.id} names no tested version`),
    run: async (ctx) => {
      const { world, script } = ctx;
      const { tested, untested } = versionsOf(script.agent)!;
      const terminal = { writable: true, cols: 80, rows: 24 };
      const good = "00000000-0000-7000-8000-0000000000a1";
      const other = "00000000-0000-7000-8000-0000000000a2";
      await world.open({ id: good, agent: script.agent.id, agent_version: tested, terminal });
      await world.open({ id: other, agent: script.agent.id, agent_version: untested, terminal });
      const phone = await world.connect("phone");
      const full = (await phone.subscribe(good)).session;
      const narrow = (await phone.subscribe(other)).session;
      equal([full.agent.support, narrow.agent.support, narrow.agent.version], ["supported", "untested", untested], "support");
      // What the tested version offers and the untested one does not is withheld for the version; what only reads stays.
      const missing = Object.keys(full.capabilities).filter((card) => !Object.hasOwn(narrow.capabilities, card));
      check(missing.includes("session.prompt@1") && missing.includes("terminal.input@1"), `prompts and terminal input are withheld: ${JSON.stringify(missing)}`);
      check(!Object.hasOwn(full.capabilities, "session.fork@1") || missing.includes("session.fork@1"), `a fork is withheld: ${JSON.stringify(missing)}`);
      for (const card of missing)
        check(narrow.withheld?.find((w) => w.capability === card)?.reasons.includes("untested_version"), `${card} withheld as untested_version: ${JSON.stringify(narrow.withheld)}`);
      check(Object.hasOwn(narrow.capabilities, "terminal.view@1"), "the terminal can still be watched");
      const diagnostic = world.notices.find((n) => n.kind === "diagnostic" && n.diagnostic.session === other);
      equal(
        diagnostic?.kind === "diagnostic" ? [diagnostic.diagnostic.code, diagnostic.diagnostic.data] : undefined,
        ["untested_version", { status: "untested", version: untested }],
        "the diagnostic",
      );
      equal(await phone.fails("session/prompt", { session: other, input_id: "p", parts: text("hello") }), "capability_missing", "a prompt is refused");
      equal(world.typed(other), "", "nothing typed");
      const listed = ((await phone.call("sessions/list", {})) as { sessions: SessionSummary[] }).sessions;
      equal(
        listed.map((s) => [s.id, s.agent.support, s.read_only]).sort(),
        [
          [good, "supported", false],
          [other, "untested", true],
        ],
        "listed with their support, the untested one read-only",
      );

      const strict = ctx.world.another({ config: { strict_tested_only: true } });
      let refused = false;
      await strict.open({ id: other, agent: script.agent.id, agent_version: untested, terminal }).catch(() => (refused = true));
      check(refused, "under strict_tested_only the untested version is refused");
      equal(strict.diagnostics(), ["session_refused"], "the diagnostic");
      equal([strict.bridge.engine.sessions(), strict.store.sessions()], [[], []], "nothing bridged, nothing stored");
      await strict.open({ id: good, agent: script.agent.id, agent_version: tested, terminal });
      equal(strict.bridge.engine.sessions(), [good], "the tested version is bridged");
    },
  }),

  define({
    card: "session.config@1",
    title: "a setting is changed in the running agent and confirmed by its record",
    needs: ["configChanged"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      // A setting the agent changes in place, with a choice other than its value (some agents report their settings with a turn).
      const inPlace = () => (phone.snapshot(session).session.config ?? []).find((c) => c.settable && c.applies !== "restart" && (c.choices ?? []).some((choice) => choice.value !== c.value));
      let option = inPlace();
      if (!option && script.deliver && script.endTurn) {
        await script.deliver(world, session, "hello");
        await script.endTurn(world, session);
        option = inPlace();
      }
      check(option !== undefined, `a setting that applies now: ${JSON.stringify(phone.snapshot(session).session.config)}`);
      const value = option.choices!.find((c) => c.value !== option!.value)!.value;
      const typed = world.typed(session);
      const id = phone.send({ method: "session/set_config", params: { session, id: option.id, value } });
      await world.settle();
      check(world.typed(session) !== typed, "keys or a command were typed");
      await script.configChanged!(world, session, option.id, value);
      const answer = phone.answers.get(id);
      check(answer?.ok, `answered: ${JSON.stringify(answer)}`);
      equal(phone.snapshot(session).session.config?.find((c) => c.id === option!.id)?.value, value, "the new value");
      equal(await phone.fails("session/set_config", { session, id: option!.id, value: "nope" }), "invalid_params", "not a choice");
    },
  }),

  define({
    card: "session.commands@1",
    title: "unknown commands and commands that open a picker are refused; others are typed like inputs",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      equal(await phone.fails("session/command", { session, input_id: "c0", name: "nope" }), "command_unknown", "unknown");
      equal(await phone.fails("session/command", { session, input_id: "c1", name: "model" }), "command_interactive", "interactive");
      const receipt = (await phone.call("session/command", { session, input_id: "c2", name: "compact" })) as InputReceipt;
      equal(receipt.state, "sending", "accepted");
      check(world.typed(session).includes("/compact"), "typed");
    },
  }),

  define({
    card: "session.actions@1",
    title: "unknown actions are unavailable; ext needs input_id",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      equal(await phone.fails("session/action", { session, action: "nope" }), "action_unavailable", "unknown");
      equal(await phone.fails("session/action", { session, action: "compact", ext: { _app: 1 } }), "invalid_params", "ext without input_id");
      const result = (await phone.call("session/action", { session, action: "compact", input_id: "a1", ext: { _app: 1 } })) as { input?: InputReceipt };
      equal(result.input?.ext, { _app: 1 }, "an input with its ext");
    },
  }),

  define({
    card: "item.full_content@1",
    title: "a long output is cut by the bridge; item/content gives back the original",
    needs: ["deliver", "toolCall", "toolResult"],
    run: async (ctx) => {
      const { script } = ctx;
      const world = ctx.world.another({ config: { max_item_text: 100 } });
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "dump");
      await script.toolCall!(world, session, "big", "cat");
      const original = Array.from({ length: 50 }, (_, i) => `line ${i} é`).join("\n");
      await script.toolResult!(world, session, "big", original);
      const item = phone.snapshot(session).items.find((i) => i.id === "big")!;
      const output = (item.body as { output?: { text: string; truncated?: string; bytes: number } }).output!;
      equal(output.truncated, "bridge", "cut by the bridge");
      let collected = "";
      for (let offset = 0; ; ) {
        const part = (await phone.call("item/content", { session, item: "big", field: "output", offset, length: 64 })) as { text: string; offset: number; total_bytes: number; eof: boolean };
        collected += part.text;
        offset = part.offset + utf8Encode(part.text).length;
        if (part.eof) break;
      }
      equal(collected, original, "the original, byte for byte");
    },
  }),

  define({
    card: "protocol",
    title: "a plain shell has terminal and bridge metadata (several clients, remote input, the local user first); its semantic capabilities are withheld as not supported",
    run: async (ctx) => {
      const { script } = ctx;
      const { shell } = await import("@agent-bridge/adapter-shell");
      const world = ctx.world.another({ adapters: [script.agent, shell], config: { lifecycle: { agents: [{ id: "shell" }] } } });
      const phone = await world.connect("phone");
      const created = (await phone.call("session/create", { agent: "shell", idempotency_key: "s" })) as { session: Session };
      const result = (await phone.call("session/subscribe", { session: created.session.id, terminal: true })) as { snapshot: SessionSnapshot; terminal?: { channel: number } };
      equal(Object.keys(result.snapshot.session.capabilities).sort(), ["session.meta@1", "terminal.input@1", "terminal.view@1"], "terminal and session metadata");
      const withheld = result.snapshot.session.withheld ?? [];
      check(withheld.length > 10 && withheld.every((w: WithheldCapability) => w.reasons.includes("not_supported_by_agent")), "everything else withheld");
      phone.type(result.terminal!.channel, "echo hi\r");
      await world.settle();
      check(world.typed(created.session.id).includes("echo hi"), "typed into the shell");
      equal(await phone.fails("session/prompt", { session: created.session.id, input_id: "p", parts: text("x") }), "capability_missing", "no prompts");
      // A second client attaches: both see the output, both may type.
      const laptop = await world.connect("laptop");
      const second = (await laptop.call("session/subscribe", { session: created.session.id, terminal: true })) as { terminal?: { channel: number } };
      await world.output(created.session.id, "hi\r\n$ ");
      check(phone.terminal.get(result.terminal!.channel)?.includes("hi") && laptop.terminal.get(second.terminal!.channel)?.includes("hi"), "output reaches both clients");
      laptop.type(second.terminal!.channel, "pwd\r");
      await world.settle();
      check(world.typed(created.session.id).includes("pwd\r"), "the second client types too");
      // The local user goes first: remote keys are dropped while they type.
      await world.bridge.onLocalInput(created.session.id);
      phone.type(result.terminal!.channel, "rm");
      await world.settle();
      check(!world.typed(created.session.id).includes("rm"), "dropped while the local user types");
      check(
        phone.of("input_dropped").some((o) => o.dropped.reason === "local_input"),
        "and reported",
      );
    },
  }),
];
