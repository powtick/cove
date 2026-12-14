/**
 * The terminal plane: channels per connection, the initial picture, local
 * input first, who decides the size, typing status, reconnecting.
 */
import type { InputReceipt, TerminalInfo } from "@agent-bridge/protocol";

import { type CapabilityCase, check, define, equal } from "./case.js";

export const terminalCases: CapabilityCase[] = [
  define({
    card: "terminal.view@1",
    title: "attaching gives a channel of this connection, then the picture before live output; channels are not reused",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await world.output(session, "$ hello\r\n");
      const phone = await world.connect("phone");
      const result = (await phone.call("session/subscribe", { session, terminal: true })) as { terminal?: TerminalInfo };
      const channel = result.terminal!.channel;
      equal(channel, 1, "the first channel of this connection");
      check((phone.terminal.get(channel) ?? "").includes("hello"), "the picture came");
      const pictureLength = phone.terminal.get(channel)!.length;
      await world.output(session, "world\r\n");
      check(phone.terminal.get(channel)!.slice(pictureLength).includes("world"), "live output after the picture");
      await phone.call("terminal/detach", { session });
      const again = (await phone.call("terminal/attach", { session })) as TerminalInfo;
      equal(again.channel, 2, "a new channel after detaching");
      const tablet = await world.connect("tablet");
      const other = (await tablet.call("terminal/attach", { session })) as TerminalInfo;
      equal(other.channel, 1, "channels are per connection");
    },
  }),

  define({
    card: "terminal.input@1",
    title: "remote input reaches the terminal; while the local user types it is dropped and reported by frame number",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone", { "session.status@1": {} });
      const result = (await phone.call("session/subscribe", { session, terminal: true })) as { terminal?: TerminalInfo };
      const channel = result.terminal!.channel;
      phone.type(channel, "ls\r");
      await world.settle();
      check(world.typed(session).includes("ls\r"), "typed");
      equal(phone.engine.status(session)?.typing, { where: "remote", conn: "phone" }, "typing: remote");
      await world.bridge.onLocalInput(session);
      // Status notifications are at least 250 ms apart.
      await world.advance(300);
      equal(phone.engine.status(session)?.typing, { where: "local" }, "typing: local");
      await world.bridge.onLocalInput(session);
      phone.type(channel, "x");
      phone.type(channel, "y");
      await world.settle();
      check(!world.typed(session).includes("xy"), "dropped while the local user types");
      const dropped = phone.of("input_dropped").map((o) => o.dropped);
      check(dropped.length > 0 && dropped.every((d) => d.reason === "local_input"), "reported");
      equal([dropped[0]!.from, dropped.at(-1)!.to], [2, 3], "by frame number (the first frame was 1)");
      await world.advance(5_000);
      equal(phone.engine.status(session)?.typing, undefined, "typing stopped");
      phone.type(channel, "z");
      await world.settle();
      check(world.typed(session).endsWith("z"), "written again once the local user stopped");
    },
  }),

  define({
    card: "terminal.input@1",
    title: "only the controller resizes; take_control is refused while the local user types",
    run: async (ctx) => {
      const { world, script } = ctx;
      // Opened at a size other than the one control is taken at, so taking control must resize.
      const session = await script.start(world, { size: { cols: 80, rows: 24 } });
      const phone = await world.connect("phone");
      await phone.call("session/subscribe", { session, terminal: true });
      equal(await phone.fails("terminal/resize", { session, cols: 100, rows: 30 }), "not_controller", "not the controller");
      await world.bridge.onLocalInput(session);
      await world.settle();
      equal(await phone.fails("terminal/take_control", { session }), "not_controller", "the local user is typing");
      await world.advance(2_000);
      const info = (await phone.call("terminal/take_control", { session, cols: 100, rows: 30 })) as TerminalInfo;
      equal(info.controller, { kind: "client", conn: "phone" }, "controller");
      check(
        world.resizes.some((r) => r.cols === 100 && r.rows === 30),
        "the terminal was resized",
      );
      await phone.call("terminal/resize", { session, cols: 90, rows: 30 });
      check(
        world.resizes.some((r) => r.cols === 90),
        "resized by the controller",
      );
    },
  }),

  define({
    card: "terminal.input@1",
    title: "take_control by a client that was not attached: the answer names the channel before the picture comes on it",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await world.output(session, "$ ready\r\n");
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const before = phone.outputs.length;
      const id = phone.send({ method: "terminal/take_control", params: { session } });
      await world.settle();
      const after = phone.outputs.slice(before);
      const answered = after.findIndex((o) => o.type === "response" && o.request === id);
      const picture = after.findIndex((o) => o.type === "terminal");
      check(answered >= 0 && picture >= 0, `an answer and a picture: ${JSON.stringify(after.map((o) => o.type))}`);
      check(answered < picture, `the answer first: ${JSON.stringify(after.map((o) => o.type))}`);
      const info = phone.answers.get(id);
      check(info?.ok && (phone.terminal.get((info.value as unknown as TerminalInfo).channel) ?? "").includes("ready"), "the picture on the channel the answer named");
    },
  }),

  define({
    card: "terminal.input@1",
    title: "a controller that detaches gives control back: the others hear it in terminal/state",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.call("session/subscribe", { session, terminal: true });
      await tablet.call("session/subscribe", { session, terminal: true });
      await phone.call("terminal/take_control", { session });
      equal(tablet.of("terminal_state").at(-1)?.state.controller, { kind: "client", conn: "phone" }, "the phone controls");
      await phone.call("terminal/detach", { session });
      equal(tablet.of("terminal_state").at(-1)?.state.controller, { kind: "none" }, "nobody controls once it detached");
      equal(await phone.fails("terminal/resize", { session, cols: 90, rows: 20 }), "not_controller", "the detached client no longer resizes");
    },
  }),

  define({
    card: "protocol",
    title: "without terminal.input@1 (an agent version nobody tested) remote terminal input is dropped and reported as not_writable, never written",
    run: async (ctx) => {
      const { script } = ctx;
      const world = ctx.world.another();
      // The version is not known, so not tested: everything that writes to the agent is withheld, the terminal stays writable.
      const session = "00000000-0000-7000-8000-0000000000aa";
      await world.open({ id: session, agent: script.agent.id, terminal: { writable: true, cols: 80, rows: 24 } });
      const phone = await world.connect("phone");
      const result = (await phone.call("session/subscribe", { session, terminal: true })) as {
        snapshot: { session: { capabilities: Record<string, unknown>; withheld?: { capability: string }[] } };
        terminal?: TerminalInfo;
      };
      check(!Object.hasOwn(result.snapshot.session.capabilities, "terminal.input@1"), "terminal.input@1 is withheld");
      check(result.terminal !== undefined, "the terminal can still be watched");
      const typed = world.typed(session);
      phone.type(result.terminal!.channel, "rm -rf x\r");
      await world.settle();
      equal(world.typed(session), typed, "nothing written");
      equal(
        phone.of("input_dropped").map((o) => [o.dropped.from, o.dropped.to, o.dropped.reason]),
        [[1, 1, "not_writable"]],
        "reported",
      );
    },
  }),

  define({
    card: "session.status@1",
    title: "local keys and remote input frames show as typing to declared clients that are not attached; dropped frames do not count; it ends after local_input_hold_ms",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const watcher = await world.connect("watcher", { "session.status@1": {} });
      await watcher.subscribe(session);
      const typist = await world.connect("typist");
      const channel = ((await typist.call("session/subscribe", { session, terminal: true })) as { terminal?: TerminalInfo }).terminal!.channel;
      const typing = () => watcher.engine.status(session)?.typing;
      typist.type(channel, "ls");
      await world.settle();
      equal(typing(), { where: "remote", conn: "typist" }, "remote typing");
      await world.advance(2_000);
      equal(typing(), undefined, "stopped after the hold");
      await world.advance(300);
      await world.bridge.onLocalInput(session);
      await world.settle();
      equal(typing(), { where: "local" }, "local typing");
      await world.advance(300);
      await world.bridge.onLocalInput(session);
      typist.type(channel, "x");
      await world.settle();
      check(typist.of("input_dropped").length > 0, "the remote frame was dropped");
      await world.advance(300);
      equal(typing(), { where: "local" }, "a dropped frame is not remote typing");
      await world.advance(2_000);
      equal(typing(), undefined, "stopped");
    },
  }),

  define({
    card: "protocol",
    title: "a reconnecting client never makes the bridge write its bytes again: terminal frames and a retried prompt reach the agent once",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const first = (await phone.call("session/subscribe", { session, terminal: true })) as { terminal?: TerminalInfo };
      phone.type(first.terminal!.channel, "abc-123");
      await world.settle();
      const receipt = (await phone.call("session/prompt", { session, input_id: "in-1", parts: [{ type: "text", text: "only once" }] })) as InputReceipt;
      equal(receipt.replayed, false, "accepted");
      const cursor = phone.snapshot(session).cursor;
      // The connection drops; the client connects again, resumes and attaches again.
      await world.disconnect(phone);
      const again = await world.connect("phone-again");
      const resumed = (await again.call("session/subscribe", { session, after: cursor, terminal: true })) as { mode: string; terminal?: TerminalInfo };
      check(resumed.terminal !== undefined, "attached again");
      await again.call("terminal/attach", { session });
      const retried = (await again.call("session/prompt", { session, input_id: "in-1", parts: [{ type: "text", text: "only once" }] })) as InputReceipt;
      equal(retried.replayed, true, "the retried prompt is a replay");
      await world.advance(1_000);
      const count = (needle: string) => world.typed(session).split(needle).length - 1;
      equal([count("abc-123"), count("only once")], [1, 1], "each written once");
    },
  }),
];
