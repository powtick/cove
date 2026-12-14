/**
 * Several clients at once: requests sent together before either is
 * answered, retries with the same id or key, a client cut off and coming
 * back while the others stay, an epoch change while clients are away.
 * "At once" means both requests reach the bridge before it answered either.
 */
import type { InputReceipt, Session, TerminalInfo } from "@agent-bridge/protocol";

import type { WorldClient } from "../world.js";
import { type CapabilityCase, check, define, equal, shown, text, turn, userTexts } from "./case.js";

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/** A request's answer once everything settled (throws when it failed). */
function value<T>(client: WorldClient, id: number | string): T {
  const answer = client.answers.get(id);
  if (!answer?.ok) throw new Error(`no successful answer: ${JSON.stringify(answer)}`);
  return answer.value as T;
}

export const raceCases: CapabilityCase[] = [
  define({
    card: "session.queue@1",
    title: "two clients prompt at once: one input is typed, the other queued and typed after that turn; each once, and both clients see the same inputs",
    needs: ["deliver", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      const a = phone.send({ method: "session/prompt", params: { session, input_id: "from-phone", parts: text("from the phone") } });
      const b = tablet.send({ method: "session/prompt", params: { session, input_id: "from-tablet", parts: text("from the tablet") } });
      await world.settle();
      equal([value<InputReceipt>(phone, a).state, value<InputReceipt>(tablet, b).state], ["sending", "queued"], "one typed, the other queued");
      equal(phone.snapshot(session).inputs, tablet.snapshot(session).inputs, "both see the same inputs");
      check(world.typed(session).includes("from the phone") && !world.typed(session).includes("from the tablet"), "only the first is typed");
      await script.deliver!(world, session);
      await script.endTurn!(world, session);
      check(world.typed(session).includes("from the tablet"), "the second is typed once the turn ended");
      await script.deliver!(world, session);
      await script.endTurn!(world, session);
      equal([count(world.typed(session), "from the phone"), count(world.typed(session), "from the tablet")], [1, 1], "each typed once");
      equal([userTexts(phone.snapshot(session)), phone.snapshot(session).inputs, tablet.snapshot(session).inputs], [["from the phone", "from the tablet"], [], []], "both delivered, in order");
    },
  }),

  define({
    card: "session.prompt@1",
    title: "the same input_id from two connections at once is one input: one receipt is new, the other replays it; it is typed once",
    needs: ["deliver"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      const params = { session, input_id: "shared", parts: text("said once") };
      const a = phone.send({ method: "session/prompt", params });
      const b = tablet.send({ method: "session/prompt", params });
      await world.settle();
      equal([value<InputReceipt>(phone, a).replayed, value<InputReceipt>(tablet, b).replayed], [false, true], "the second is a replay");
      await script.deliver!(world, session);
      equal(count(world.typed(session), "said once"), 1, "typed once");
      equal(userTexts(tablet.snapshot(session)), ["said once"], "one user message");
    },
  }),

  define({
    card: "bridge.lifecycle@1",
    title: "two clients create with the same idempotency key at once: one session and one launch, the same answer to both",
    run: async (ctx) => {
      const { world, script } = ctx;
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      const params = { agent: script.agent.id, idempotency_key: "one" };
      const a = phone.send({ method: "session/create", params });
      const b = tablet.send({ method: "session/create", params });
      await world.settle();
      equal(value<{ session: Session }>(phone, a).session.id, value<{ session: Session }>(tablet, b).session.id, "the same session");
      equal(world.launches.length, 1, "launched once");
    },
  }),

  define({
    card: "terminal.input@1",
    title: "two clients take control at once: both are answered and the later one is the controller; everyone hears it, and the other no longer resizes",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world, { size: { cols: 80, rows: 24 } });
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.call("session/subscribe", { session, terminal: true });
      await tablet.call("session/subscribe", { session, terminal: true });
      const a = phone.send({ method: "terminal/take_control", params: { session, cols: 100, rows: 30 } });
      const b = tablet.send({ method: "terminal/take_control", params: { session, cols: 120, rows: 40 } });
      await world.settle();
      equal(
        [value<TerminalInfo>(phone, a).controller, value<TerminalInfo>(tablet, b).controller],
        [
          { kind: "client", conn: "phone" },
          { kind: "client", conn: "tablet" },
        ],
        "each answer says who it made the controller",
      );
      equal(
        [phone.of("terminal_state").at(-1)?.state.controller, tablet.of("terminal_state").at(-1)?.state.controller],
        [
          { kind: "client", conn: "tablet" },
          { kind: "client", conn: "tablet" },
        ],
        "both hear who it is now",
      );
      equal(world.resizes.at(-1), { session, cols: 120, rows: 40 }, "the terminal has the controller's size");
      equal(await phone.fails("terminal/resize", { session, cols: 90, rows: 30 }), "not_controller", "the other no longer resizes");
    },
  }),

  define({
    card: "interaction.permission@1",
    title: "an answer retried with its idempotency key after the reply was lost is answered once: the same result, one answer to the agent",
    needs: ["deliver", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      let phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction, held } = await script.permission!(world, session, "rm");
      const pending = phone.snapshot(session).interactions.find((i) => i.id === interaction)!;
      const option = (pending.options.find((o) => o.kind === "allow_once") ?? pending.options.find((o) => o.kind.startsWith("allow") && !o.persists) ?? pending.options[0]!).id;
      const params = { session, interaction, occurrence: pending.occurrence, option, idempotency_key: "answer-1" };
      // The reply is lost with the connection: the client sends it again on a new one.
      phone.send({ method: "interaction/respond", params });
      phone = await world.reconnect(phone, "phone-again");
      await phone.subscribe(session);
      if (script.takeAnswer && phone.snapshot(session).interactions.find((i) => i.id === interaction)?.state !== "resolved") await script.takeAnswer(world, session, interaction);
      const again = await phone.request("interaction/respond", params);
      check(again.ok, `the retry gets the result, not already_resolved: ${JSON.stringify(again)}`);
      equal((again.value as { resolution: { outcome: string } }).resolution.outcome, "allowed", "the same result");
      const decided = world.hookAnswers.filter((h) => h.session === session && h.body !== undefined).length;
      check(decided <= 1, "the agent got one answer");
      if (decided === 1) equal((await held).status, 200, "through the held hook");
    },
  }),

  define({
    card: "protocol",
    title: "a client cut off comes back with its cursor while another stays: it gets what it missed once each and in order, and both end the same",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      let phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      await turn(world, script, session, 1);
      const cursor = phone.snapshot(session).cursor;
      await world.disconnect(phone);
      for (const n of [2, 3]) await turn(world, script, session, n);
      phone = await world.reconnect(phone, "phone-again");
      const answer = (await phone.call("session/subscribe", { session, after: cursor })) as { mode: string };
      equal(answer.mode, "replay", "a replay");
      const missed = tablet.snapshot(session).cursor.seq - cursor.seq;
      equal(
        phone.events.filter((e) => e.session === session).map((e) => e.seq),
        Array.from({ length: missed }, (_, i) => cursor.seq + 1 + i),
        "what it missed, once each, in order",
      );
      await turn(world, script, session, 4);
      equal(shown(phone.snapshot(session)), shown(tablet.snapshot(session)), "both the same");
      equal(userTexts(phone.snapshot(session)), ["question 1", "question 2", "question 3", "question 4"], "nothing lost");
    },
  }),

  define({
    card: "session.rewind@1",
    title: "when the epoch changes, subscribers are told to subscribe again and a client back with a cursor of the old epoch gets a snapshot, never events of both epochs",
    needs: ["deliver", "reply", "endTurn", "rewind"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      let tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      for (const n of [1, 2]) await turn(world, script, session, n);
      const old = tablet.snapshot(session).cursor;
      const second = tablet.snapshot(session).turns.at(-1)!.id;
      await world.disconnect(tablet);
      await script.rewind!(world, session, second);
      equal(
        phone.of("resync").map((r) => r.reason),
        ["rewound"],
        "the subscriber is told",
      );
      const fresh = await phone.subscribe(session);
      check(fresh.cursor.epoch > old.epoch, "a new epoch");
      tablet = await world.reconnect(tablet, "tablet-again");
      const before = tablet.events.length;
      const answer = (await tablet.call("session/subscribe", { session, after: old })) as { mode: string; reset?: string };
      check(answer.mode === "snapshot" && answer.reset !== undefined, `a snapshot with a reset reason: ${JSON.stringify(answer)}`);
      check(
        tablet.events.slice(before).every((e) => e.epoch === fresh.cursor.epoch),
        "no event of the old epoch",
      );
      equal(shown(tablet.snapshot(session)), shown(phone.snapshot(session)), "the same timeline as the subscriber");
      equal(userTexts(tablet.snapshot(session)), ["question 1"], "without the rewound turn");
    },
  }),
];
