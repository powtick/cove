/**
 * Recovery after the product restarts (sessions.md, "Recovery after a
 * bridge restart"): a new bridge on the same store and agent files, the
 * sessions opened again with their ids. Run with a product's
 * {@link WorldStores}, a restart reopens its store, which then knows only
 * what it stored.
 */
import type { InputReceipt, PendingInput, SessionSnapshot, SessionSummary, TerminalInfo } from "@agent-bridge/protocol";

import type { World, WorldClient } from "../world.js";
import { type CapabilityCase, check, define, equal, shown, text, turn, userTexts } from "./case.js";

/**
 * Opens a session again after a restart, as the product does with what it
 * kept of the session: its terminal still alive (`reattach` names the run),
 * or gone (no terminal).
 */
async function reopen(world: World, session: string, run?: string): Promise<void> {
  const { terminal, reattach: _gone, ...spec } = world.specs.get(session)!;
  await world.open(run === undefined || terminal === undefined ? spec : { ...spec, terminal, reattach: { run } });
}

const inputsOf = (s: SessionSnapshot): [string, string, string | undefined][] => s.inputs.map((i: PendingInput) => [i.id, i.state, i.error?.name]);

export const restartCases: CapabilityCase[] = [
  define({
    reopens: true,
    card: "protocol",
    title: "after a restart every session is back from the store with its history, not fresh: a live terminal is the same run, a session whose terminal is gone exited and can be resumed",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const live = await script.start(world);
      const gone = await script.start(world);
      await turn(world, script, live, 1);
      await turn(world, script, gone, 1);
      const phone = await world.connect("phone");
      const run = (await phone.subscribe(live)).session.run?.id;
      check(run !== undefined, "the live session has a run");
      await world.advance(1_000);

      const second = world.restart();
      // The store knows both sessions; the product opens them again.
      check(second.store.sessions().includes(live) && second.store.sessions().includes(gone), "both are stored");
      await reopen(second, live, run);
      await reopen(second, gone);
      const tablet = await second.connect("tablet");
      const a = await tablet.subscribe(live);
      const b = await tablet.subscribe(gone);
      equal([a.session.state.presence, a.session.run?.id, a.session.state.fresh], ["live", run, false], "the live one: the same run, not fresh");
      equal(
        [b.session.state.presence, b.session.run, b.session.resumable, b.session.state.fresh],
        ["exited", undefined, b.session.native !== undefined, false],
        "the other: exited, resumable when its agent's id is known",
      );
      equal([userTexts(a), userTexts(b)], [["question 1"], ["question 1"]], "their history");
      const listed = ((await tablet.call("sessions/list", {})) as { sessions: SessionSummary[] }).sessions.map((s) => s.id);
      check(listed.includes(live) && listed.includes(gone), `both listed: ${JSON.stringify(listed)}`);
      equal(second.errors(), [], "nothing went wrong storing what came after");
      // The live one goes on where it was.
      await turn(second, script, live, 2);
      equal(userTexts(tablet.snapshot(live)), ["question 1", "question 2"], "it goes on");
    },
  }),

  define({
    reopens: true,
    card: "protocol",
    title: "after a restart an input that was being typed is unknown with the error restarted, and it is never typed again",
    needs: ["deliver", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const run = (await phone.subscribe(session)).session.run!.id;
      const receipt = (await phone.call("session/prompt", { session, input_id: "typed", parts: text("typed before the restart") })) as InputReceipt;
      equal(receipt.state, "sending", "being typed");

      const second = world.restart();
      await reopen(second, session, run);
      const tablet = await second.connect("tablet");
      equal(inputsOf(await tablet.subscribe(session)), [["typed", "unknown", "restarted"]], "unknown: restarted");
      await second.advance(60_000);
      equal(second.typed(session), "", "never typed again");
      // Sent again with its id, it is not typed either: the same input.
      const again = (await tablet.call("session/prompt", { session, input_id: "typed", parts: text("typed before the restart") })) as InputReceipt;
      equal([again.replayed, again.state, second.typed(session)], [true, "unknown", ""], "a retry is the same input");
    },
  }),

  define({
    reopens: true,
    card: "session.queue@1",
    title: "after a restart queued inputs stay queued and the queue pauses (restarted while the terminal lives, exited when it is gone); input/resume sends each once",
    needs: ["deliver", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const live = await script.start(world);
      const gone = await script.start(world);
      const phone = await world.connect("phone");
      const run = (await phone.subscribe(live)).session.run!.id;
      await phone.subscribe(gone);
      for (const session of [live, gone]) {
        await script.deliver!(world, session, "working");
        for (const id of ["q1", "q2"]) {
          const receipt = (await phone.call("session/prompt", { session, input_id: `${session}-${id}`, parts: text(`queued ${id}`) })) as InputReceipt;
          equal(receipt.state, "queued", `${id} waits for the turn`);
        }
      }

      const second = world.restart();
      await reopen(second, live, run);
      await reopen(second, gone);
      const tablet = await second.connect("tablet");
      const a = await tablet.subscribe(live);
      const b = await tablet.subscribe(gone);
      equal(
        [inputsOf(a), a.session.queue_paused?.reason],
        [
          [
            [`${live}-q1`, "queued", undefined],
            [`${live}-q2`, "queued", undefined],
          ],
          "restarted",
        ],
        "the live one's queue",
      );
      equal(
        [inputsOf(b), b.session.queue_paused?.reason],
        [
          [
            [`${gone}-q1`, "queued", undefined],
            [`${gone}-q2`, "queued", undefined],
          ],
          "exited",
        ],
        "the other one's queue",
      );
      // The turn that ran before the restart ends; nothing is sent until a client resumes the queue.
      await script.endTurn!(second, live);
      equal(second.typed(live), "", "paused: nothing typed");
      await tablet.call("input/resume", { session: live });
      check(second.typed(live).includes("queued q1") && !second.typed(live).includes("queued q2"), "the first one is typed");
      await script.deliver!(second, live);
      await script.endTurn!(second, live);
      await script.deliver!(second, live);
      await script.endTurn!(second, live);
      const typed = second.typed(live);
      equal([typed.split("queued q1").length - 1, typed.split("queued q2").length - 1], [1, 1], "each typed once");
      equal(inputsOf(tablet.snapshot(live)), [], "both delivered");
    },
  }),

  define({
    reopens: true,
    card: "interaction.permission@1",
    title: "after a restart an interaction still waiting is shown again as a new occurrence: the old occurrence is stale, and the agent's own answer settles it",
    needs: ["deliver", "permission", "answerAtTerminal"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const run = (await phone.subscribe(session)).session.run!.id;
      await script.deliver!(world, session, "do it");
      const { interaction } = await script.permission!(world, session, "rm");
      const before = phone.snapshot(session).interactions.find((i) => i.id === interaction)!;
      equal(before.state, "pending", "waiting");

      const second = world.restart();
      await reopen(second, session, run);
      const tablet = await second.connect("tablet");
      const after = (await tablet.subscribe(session)).interactions.find((i) => i.id === interaction);
      check(after !== undefined && after.state === "pending" && after.occurrence !== before.occurrence, `a new occurrence of the same interaction: ${JSON.stringify(after)}`);
      const option = before.options[0]!.id;
      equal(await tablet.fails("interaction/respond", { session, interaction, occurrence: before.occurrence, option }), "stale_request", "the old occurrence is stale");
      // The held hook went with the old bridge: the agent's own dialog is answered.
      await script.answerAtTerminal!(second, session, interaction, option);
      const settled = tablet.snapshot(session).interactions.find((i) => i.id === interaction);
      check(settled !== undefined && settled.state !== "pending", `settled at the terminal: ${JSON.stringify(settled?.state)}`);
      equal(second.errors(), [], "no errors");
    },
  }),

  define({
    reopens: true,
    card: "terminal.input@1",
    title: "after a restart a reattached terminal goes on: clients attach and see its output, their input reaches it, its log continues",
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const run = (await phone.subscribe(session)).session.run!.id;
      await world.output(session, "before the restart\r\n");
      const stored = (await world.store.head(session)).term_seq;
      check(stored > 0, "the terminal log has entries");

      const second = world.restart();
      await reopen(second, session, run);
      const tablet = await second.connect("tablet");
      const { terminal } = (await tablet.call("session/subscribe", { session, terminal: true })) as { terminal?: TerminalInfo };
      check(terminal?.writable === true, "attached, writable");
      await second.output(session, "after the restart\r\n");
      check((tablet.terminal.get(terminal.channel) ?? "").includes("after the restart"), "its output reaches the client");
      tablet.type(terminal.channel, "ls\r");
      await second.settle();
      equal(second.typed(session), "ls\r", "the client's input reaches the terminal");
      const term = await second.store.readTerm(session);
      check(term.length > stored && term.every((e, i) => i === 0 || e.seq > term[i - 1]!.seq), "the log continues after what was stored, in order");
      equal(second.errors(), [], "no errors");
    },
  }),

  define({
    reopens: true,
    card: "protocol",
    title: "a client comes back across a restart from its cursor: the events it missed come once each and in order, and it ends where a new subscriber starts",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      let phone: WorldClient = await world.connect("phone");
      const run = (await phone.subscribe(session)).session.run!.id;
      await turn(world, script, session, 1);
      const cursor = phone.snapshot(session).cursor;
      // The phone's connection breaks; the agent goes on, then the product restarts.
      await world.disconnect(phone);
      await turn(world, script, session, 2);
      const second = world.restart();
      await reopen(second, session, run);
      await turn(second, script, session, 3);

      phone = await second.reconnect(phone, "phone-2");
      const answer = (await phone.call("session/subscribe", { session, after: cursor })) as { mode: string };
      equal(answer.mode, "replay", "a replay");
      const head = (await second.store.head(session)).event_seq;
      const got = phone.events.filter((e) => e.session === session).map((e) => e.seq);
      equal(
        got,
        Array.from({ length: head - cursor.seq }, (_, i) => cursor.seq + 1 + i),
        "every missed event once, in order",
      );
      equal(phone.of("resync"), [], "no resync");
      const tablet = await second.connect("tablet");
      equal(shown(phone.snapshot(session)), shown(await tablet.subscribe(session)), "the same as a new subscriber");
      equal(userTexts(phone.snapshot(session)), ["question 1", "question 2", "question 3"], "nothing lost");
    },
  }),

  define({
    reopens: true,
    card: "bridge.import@1",
    title: "imported sessions outlive a restart: the product opens them from the summary table, they read their files on first open, and importing again adds nothing",
    needs: ["history"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const path = await script.history!(world, "r-1", "answer from the file");
      const phone = await world.connect("phone");
      equal(await phone.call("sessions/import", {}), { imported: 1, skipped: 0 }, "imported");
      await world.advance(1_000);

      const second = world.restart();
      // The product knows its sessions from the summary table: id and agent.
      const summaries = (await second.store.listSummaries({ limit: 100 })).summaries;
      equal(
        summaries.map((s) => s.origin?.kind),
        ["imported"],
        "the imported session's summary",
      );
      for (const s of summaries) await second.open({ id: s.id, agent: s.agent.id });
      const tablet = await second.connect("tablet");
      equal(await tablet.call("sessions/import", {}), { imported: 0, skipped: 1 }, "importing again adds nothing");
      const listed = ((await tablet.call("sessions/list", {})) as { sessions: SessionSummary[] }).sessions;
      equal(
        listed.map((s) => [s.id, s.state.presence]),
        [[summaries[0]!.id, "detached"]],
        "listed, cold",
      );
      const opened = await tablet.subscribe(summaries[0]!.id);
      check(
        opened.items.some((i) => i.body.type === "agent_message" && (i.body as { text: string }).text === "answer from the file"),
        `the timeline comes from ${path}`,
      );
      equal(second.errors(), [], "no errors");
    },
  }),
];
