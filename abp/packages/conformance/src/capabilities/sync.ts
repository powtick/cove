/**
 * Sync, the session list, history, folding, filtering, streamed text, the
 * transient status, the to-do list and the session's own metadata.
 */
import { type HistoryResult, type Item, type TodoEntry, utf8Encode } from "@agent-bridge/protocol";

import { type CapabilityCase, check, define, equal, turn, userTexts, without } from "./case.js";

/** Runs `n` prompt-and-answer turns typed at the terminal (no client input). */
async function turns(ctx: Parameters<CapabilityCase["run"]>[0], session: string, n: number, from = 1): Promise<void> {
  for (let i = from; i < from + n; i++) await turn(ctx.world, ctx.script, session, i);
}

export const syncCases: CapabilityCase[] = [
  define({
    card: "protocol",
    title: "a snapshot holds the session and its turns; live events follow it",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await turns(ctx, session, 1);
      const phone = await world.connect("phone");
      const snapshot = await phone.subscribe(session);
      equal(userTexts(snapshot), ["question 1"], "turns in the snapshot");
      check(snapshot.cursor.epoch >= 1 && snapshot.cursor.seq > 0, "the snapshot has a cursor");
      await turns(ctx, session, 1, 2);
      equal(userTexts(phone.snapshot(session)), ["question 1", "question 2"], "live events applied");
      equal(phone.of("resync"), [], "no resync");
    },
  }),

  define({
    card: "protocol",
    title: "a resume within reach replays the missed events, then session/synced",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await turns(ctx, session, 1);
      const mid = phone.snapshot(session).cursor;
      await turns(ctx, session, 1, 2);
      // A client that saw only up to `mid` catches up by replay.
      const fresh = await world.connect("watch");
      const answer = await fresh.request("session/subscribe", { session, after: mid });
      check(answer.ok, "subscribe with after");
      equal((answer.value as { mode: string }).mode, "replay", "mode");
    },
  }),

  define({
    card: "protocol",
    title: "a cursor from another epoch or ahead of the bridge gets a snapshot with a reset reason",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await turns(ctx, session, 1);
      const phone = await world.connect("phone");
      const ahead = await phone.call("session/subscribe", { session, after: { epoch: 1, seq: 10_000 } });
      equal([(ahead as { mode: string }).mode, (ahead as { reset?: string }).reset], ["snapshot", "cursor_ahead"], "cursor ahead");
      const other = await phone.call("session/subscribe", { session, after: { epoch: 7, seq: 1 } });
      equal([(other as { mode: string }).mode, (other as { reset?: string }).reset], ["snapshot", "epoch_changed"], "another epoch");
    },
  }),

  define({
    card: "protocol",
    title: "snapshots carry the last tail_turns turns; history pages go back to the first",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await turns(ctx, session, 5);
      const phone = await world.connect("phone");
      const snapshot = await phone.subscribe(session, { tail_turns: 2 });
      equal(userTexts(snapshot), ["question 4", "question 5"], "the last two turns");
      check(snapshot.has_more_before && snapshot.before !== undefined, "older turns exist");
      await phone.call("session/history", { session, before: snapshot.before!, turns: 2, epoch: snapshot.cursor.epoch });
      equal(userTexts(phone.snapshot(session)), ["question 2", "question 3", "question 4", "question 5"], "after one page");
      const after = phone.snapshot(session);
      await phone.call("session/history", { session, before: after.before!, turns: 2, epoch: after.cursor.epoch });
      equal(userTexts(phone.snapshot(session)), ["question 1", "question 2", "question 3", "question 4", "question 5"], "after two pages");
      equal(phone.snapshot(session).has_more_before, false, "nothing older");
      const wrong = await phone.fails("session/history", { session, before: snapshot.before!, epoch: snapshot.cursor.epoch + 1 });
      equal(wrong, "epoch_changed", "a page for another epoch");
    },
  }),

  define({
    card: "protocol",
    title: "a snapshot without turns (tail_turns: 0) still gives the token to page back to all of them",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await turns(ctx, session, 3);
      const phone = await world.connect("phone");
      const snapshot = await phone.subscribe(session, { tail_turns: 0 });
      equal([snapshot.turns.length, snapshot.has_more_before], [0, true], "no turns, older ones exist");
      check(snapshot.before !== undefined, "a token to page back");
      await phone.call("session/history", { session, before: snapshot.before!, epoch: snapshot.cursor.epoch });
      equal(userTexts(phone.snapshot(session)), ["question 1", "question 2", "question 3"], "every turn after one page");
      equal(phone.snapshot(session).has_more_before, false, "nothing older");
    },
  }),

  define({
    card: "protocol",
    title: "a history page is at most half of max_frame_payload: a turn too large for one page comes in several, the token pointing inside it",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { script } = ctx;
      const max = 16 * 1024;
      const world = ctx.world.another({ config: { max_frame_payload: max } });
      const session = await script.start(world);
      await turns({ world, script }, session, 1);
      // One long turn: forty answers of about 600 bytes each, far more than half a frame.
      await script.deliver!(world, session, "a long one");
      const replies = Array.from({ length: 40 }, (_, i) => `${String(i + 1).padStart(2, "0")} ${"x".repeat(600)}`);
      for (const text of replies) await script.reply!(world, session, text);
      await script.endTurn!(world, session);
      await turns({ world, script }, session, 1, 3);
      const phone = await world.connect("phone");
      const snapshot = await phone.subscribe(session, { tail_turns: 1 });
      equal(userTexts(snapshot), ["question 3"], "the last turn");
      const sizes: number[] = [];
      let pages = 0;
      for (let at = phone.snapshot(session); at.has_more_before; at = phone.snapshot(session)) {
        const page = (await phone.call("session/history", { session, before: at.before!, epoch: at.cursor.epoch, turns: 5 })) as unknown as HistoryResult;
        sizes.push(utf8Encode(JSON.stringify(page)).length);
        pages++;
        check(pages < 50, "paging ends");
      }
      check(pages >= 3, `the long turn took several pages: ${pages}`);
      check(
        sizes.every((n) => n <= max / 2),
        `every page within half a frame: ${JSON.stringify(sizes)}`,
      );
      const all = phone.snapshot(session);
      equal(userTexts(all), ["question 1", "a long one", "question 3"], "every turn");
      const long = all.items.find((i) => i.body.type === "user_message" && (i.body as { text: string }).text === "a long one")?.turn;
      const answers = all.items.filter((i) => i.turn === long && i.body.type === "agent_message").map((i) => (i.body as { text: string }).text);
      equal(answers, replies, "every answer of the long turn, once, in order");
    },
  }),

  define({
    card: "protocol",
    title: "the turns of a snapshot are at most half of max_frame_payload: fewer than tail_turns, or part of a newest one that is too large, and paging back brings the rest",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { script } = ctx;
      const max = 16 * 1024;
      const world = ctx.world.another({ config: { max_frame_payload: max } });
      const session = await script.start(world);
      const answers = (n: number) => Array.from({ length: n }, (_, i) => `${String(i + 1).padStart(2, "0")} ${"x".repeat(600)}`);
      const ask = async (text: string, replies: readonly string[]) => {
        await script.deliver!(world, session, text);
        for (const reply of replies) await script.reply!(world, session, reply);
        await script.endTurn!(world, session);
      };
      /** Subscribes, checks the size, pages back to the first turn and gives each turn's answers. */
      const read = async (name: string, texts: readonly string[]) => {
        const client = await world.connect(name);
        const { turns: held, items, interactions, has_more_before } = await client.subscribe(session);
        const size = utf8Encode(JSON.stringify({ turns: held, items, interactions })).length;
        check(size <= max / 2, `the turns of the snapshot within half a frame: ${size}`);
        check(held.length > 0 && items.length > 0 && has_more_before, "it holds the newest turn and says there is more");
        let pages = 0;
        for (let at = client.snapshot(session); at.has_more_before; at = client.snapshot(session)) {
          await client.call("session/history", { session, before: at.before!, epoch: at.cursor.epoch });
          check(++pages < 50, "paging ends");
        }
        const whole = client.snapshot(session);
        equal(userTexts(whole), texts, "every turn");
        return whole.turns.map((t) => whole.items.filter((i) => i.turn === t.id && i.body.type === "agent_message").map((i) => (i.body as { text: string }).text));
      };
      // Eight turns of about 2.5 KB each: together more than a frame.
      const texts = Array.from({ length: 8 }, (_, i) => `turn ${i + 1}`);
      for (const text of texts) await ask(text, answers(3));
      const many = await read("many", texts);
      equal(
        many,
        texts.map(() => answers(3)),
        "every answer of many turns, once, in order",
      );
      // Now the newest turn alone is larger than a frame.
      await ask("a long one", answers(40));
      const long = await read("long", [...texts, "a long one"]);
      equal(long.at(-1), answers(40), "every answer of the long turn, once, in order");
    },
  }),

  define({
    card: "protocol",
    title: "session/history with a filter needs sync.filter@1: capability_missing",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { script } = ctx;
      const world = ctx.world.another({ adapters: [without(script.agent, ["sync.filter@1"])] });
      const session = await script.start(world);
      await turns({ world, script }, session, 3);
      const phone = await world.connect("phone");
      const snapshot = await phone.subscribe(session, { tail_turns: 1 });
      const answer = await phone.request("session/history", { session, before: snapshot.before!, epoch: snapshot.cursor.epoch, filter: { exclude_item_types: ["reasoning"] } });
      check(!answer.ok && answer.error.data?.name === "capability_missing" && answer.error.data.capability === "sync.filter@1", `refused: ${JSON.stringify(answer)}`);
      check((await phone.request("session/history", { session, before: snapshot.before!, epoch: snapshot.cursor.epoch })).ok, "without a filter it pages");
    },
  }),

  define({
    card: "history.fold@1",
    title: "folded turns keep the user message and the answer; session/turn gives the same items as unfolded",
    needs: ["deliver", "reply", "endTurn", "toolCall", "toolResult"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      await script.deliver!(world, session, "build it");
      await script.toolCall!(world, session, "c1", "make");
      await script.toolResult!(world, session, "c1", "ok");
      await script.reply!(world, session, "built");
      await script.endTurn!(world, session);
      const plain = await world.connect("plain");
      const full = await plain.subscribe(session);
      const folder = await world.connect("folder");
      const folded = await folder.subscribe(session, { fold: true });
      equal(
        folded.items.map((i) => i.body.type),
        ["user_message", "agent_message"],
        "kept items",
      );
      equal(
        folded.folds?.map((f) => [f.hidden_items, f.tool_counts]),
        [[1, { execute: 1 }]],
        "the fold",
      );
      const turn = folded.turns[0]!.id;
      const expanded = (await folder.call("session/turn", { session, turn, epoch: folded.cursor.epoch })) as { items: Item[] };
      equal(
        expanded.items.map((i) => i.id),
        full.items.map((i) => i.id),
        "expanded items",
      );
      equal(folder.snapshot(session).folds ?? [], [], "no fold left");
    },
  }),

  define({
    card: "sync.filter@1",
    title: "filtered items are left out of snapshots and replaced by placeholders, seq stays continuous",
    needs: ["deliver", "reply", "endTurn", "toolCall", "toolResult"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const watch = await world.connect("watch");
      const before = await watch.subscribe(session, { filter: { exclude_tool_kinds: ["execute"] } });
      await script.deliver!(world, session, "run it");
      await script.toolCall!(world, session, "c1", "ls");
      await script.toolResult!(world, session, "c1", "a b");
      await script.reply!(world, session, "done");
      await script.endTurn!(world, session);
      const after = watch.snapshot(session);
      equal(
        after.items.map((i) => i.body.type),
        ["user_message", "agent_message"],
        "no tool call",
      );
      check(after.cursor.seq > before.cursor.seq, "the cursor moved on");
      equal(watch.of("resync"), [], "no gaps from placeholders");
      const fresh = await world.connect("fresh");
      const snapshot = await fresh.subscribe(session, { filter: { exclude_tool_kinds: ["execute"] } });
      equal(
        snapshot.items.map((i) => i.body.type),
        ["user_message", "agent_message"],
        "snapshot without the tool call",
      );
    },
  }),

  define({
    card: "stream.delta@1",
    title: "streamed text reaches clients that declared it, chunk by chunk; the final text is a numbered update",
    needs: ["deliver", "reply", "stream", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const streaming = await world.connect("streaming", { "stream.delta@1": {} });
      const plain = await world.connect("plain");
      await streaming.subscribe(session);
      await plain.subscribe(session);
      await script.deliver!(world, session, "tell me");
      await script.reply!(world, session, "", { id: "m1", final: false });
      await script.stream!(world, session, "m1", "Hel");
      await script.stream!(world, session, "m1", "lo");
      equal(streaming.engine.streamText(session, "m1"), { field: "text", text: "Hello" }, "streamed so far");
      equal(plain.of("stream"), [], "nothing for a client that did not declare it");
      await script.reply!(world, session, "Hello", { id: "m1" });
      equal(streaming.engine.streamText(session, "m1"), undefined, "streamed text dropped once stored");
      const item = plain.snapshot(session).items.find((i) => i.id === "m1");
      equal([item?.final, (item?.body as { text?: string })?.text], [true, "Hello"], "the stored item");
    },
  }),

  define({
    card: "session.todos@1",
    title: "Session.todos is the latest to-do list, replaced as a whole and pointing at its item, also when that item is not paged in",
    needs: ["deliver", "reply", "endTurn", "todos"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const first: TodoEntry[] = [
        { text: "Read the code", status: "completed" },
        { text: "Write the fix", status: "in_progress", active_text: "Writing the fix" },
        { text: "Run the tests", status: "pending" },
      ];
      const second: TodoEntry[] = [
        { text: "Write the fix", status: "completed" },
        { text: "Run the tests", status: "in_progress" },
      ];
      await script.deliver!(world, session, "fix it");
      await script.todos!(world, session, "todo-1", first);
      const todos = () => [phone.snapshot(session).session.todos?.entries, phone.snapshot(session).session.todos?.item];
      equal(todos(), [first, "todo-1"], "the list and the item it came from");
      const call = phone.snapshot(session).items.find((i) => i.id === "todo-1")?.body as { type?: string; kind?: string } | undefined;
      equal([call?.type, call?.kind], ["tool_call", "todo"], "a to-do tool call");
      await script.todos!(world, session, "todo-2", second);
      await script.reply!(world, session, "fixed");
      await script.endTurn!(world, session);
      equal(todos(), [second, "todo-2"], "replaced as a whole, not merged");
      await turns(ctx, session, 2);
      const late = await world.connect("late");
      const snapshot = await late.subscribe(session, { tail_turns: 1 });
      check(!snapshot.items.some((i) => i.id === "todo-2"), "the to-do call is not in the snapshot");
      equal([snapshot.session.todos?.entries, snapshot.session.todos?.item], [second, "todo-2"], "the latest list all the same");
    },
  }),

  define({
    card: "session.status@1",
    title: "session/status reaches only clients that declared it, the latest status is in their snapshots, a cleared field goes away",
    needs: ["activity"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const watcher = await world.connect("watcher", { "session.status@1": {} });
      const plain = await world.connect("plain");
      await watcher.subscribe(session);
      await plain.subscribe(session);
      await script.activity!(world, session, "Reading the code");
      equal(watcher.engine.status(session)?.activity_detail?.text, "Reading the code", "the declared client got it");
      equal(plain.of("status"), [], "nothing for a client that did not declare it");
      const late = await world.connect("late", { "session.status@1": {} });
      equal((await late.subscribe(session)).status?.activity_detail?.text, "Reading the code", "the latest status in the snapshot");
      const latePlain = await world.connect("late-plain");
      equal((await latePlain.subscribe(session)).status, undefined, "no status in the snapshot of a client that did not declare it");
      await world.advance(300);
      await script.activity!(world, session);
      // A cleared field is sent as null: the client's status loses it.
      equal(watcher.engine.status(session)?.activity_detail, undefined, "cleared");
      equal(plain.of("status"), [], "still nothing for the other client");
    },
  }),

  define({
    card: "session.status@1",
    title: "notifications are at least status_min_interval_ms apart; what changed meanwhile goes out as one",
    needs: ["activity"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const watcher = await world.connect("watcher", { "session.status@1": {} });
      await watcher.subscribe(session);
      await world.advance(1_000);
      const sent = () => watcher.of("status").length;
      const before = sent();
      await script.activity!(world, session, "Step 1");
      await script.activity!(world, session, "Step 2");
      await script.activity!(world, session, "Step 3");
      equal([sent() - before, watcher.engine.status(session)?.activity_detail?.text], [1, "Step 1"], "one notification at once");
      await world.advance(100);
      equal(sent() - before, 1, "nothing more within the interval");
      await world.advance(200);
      equal([sent() - before, watcher.engine.status(session)?.activity_detail?.text], [2, "Step 3"], "the rest as one notification once the interval passed");
    },
  }),

  define({
    card: "session.status@1",
    title: "input_draft says whether the agent's input box holds unsent text, read from the screen",
    needs: ["inputBox"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const watcher = await world.connect("watcher", { "session.status@1": {} });
      await watcher.subscribe(session);
      await script.inputBox!(world, session, "");
      equal(watcher.engine.status(session)?.input_draft, false, "empty");
      await world.advance(300);
      await script.inputBox!(world, session, "half a thought");
      equal(watcher.engine.status(session)?.input_draft, true, "a draft");
      await world.advance(300);
      await script.inputBox!(world, session, "");
      equal(watcher.engine.status(session)?.input_draft, false, "sent or cleared");
    },
  }),

  define({
    card: "bridge.sessions@1",
    title: "watching gets one change per session change with consecutive seq; list pages; forget removes",
    needs: ["deliver", "reply", "endTurn"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const phone = await world.connect("phone");
      await phone.call("sessions/watch", { watch: true });
      const session = await script.start(world);
      await world.advance(300);
      const listed = (await phone.call("sessions/list", {})) as { sessions: { id: string }[] };
      check(
        listed.sessions.some((s) => s.id === session),
        "the session is listed",
      );
      const changes = phone.of("list_changed").length;
      check(changes > 0, "changes arrived");
      equal(phone.of("list_reset"), [], "seq stayed consecutive");
      await world.bridge.forgetSession(session);
      await world.settle();
      check(!phone.engine.list().some((s) => s.id === session), "removed from the list");
    },
  }),

  define({
    card: "session.meta@1",
    title: "a user title is not overwritten; null gives it back; archived sessions leave the default list",
    needs: ["title"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      const title = () => [phone.snapshot(session).session.title, phone.snapshot(session).session.title_source];
      await script.title!(world, session, "From the agent");
      equal(title(), ["From the agent", "agent"], "the agent's title");
      await phone.call("session/set_meta", { session, title: "Mine" });
      equal(title(), ["Mine", "user"], "user title");
      await script.title!(world, session, "Renamed by the agent");
      equal(title(), ["Mine", "user"], "the agent does not overwrite a user title");
      await phone.call("session/set_meta", { session, title: null });
      check(phone.snapshot(session).session.title_source !== "user" && phone.snapshot(session).session.title !== "Mine", `the user title is dropped: ${JSON.stringify(title())}`);
      await script.title!(world, session, "Named again");
      equal(title(), ["Named again", "agent"], "the agent's titles count again");
      await phone.call("sessions/watch", { watch: true });
      await phone.call("session/set_meta", { session, ext: { _app: { pinned: true } } });
      equal(phone.snapshot(session).session.ext, { _app: { pinned: true } }, "ext merged");
      const withExt = (await phone.call("sessions/list", {})) as { sessions: { id: string; ext?: unknown }[] };
      equal(withExt.sessions.find((s) => s.id === session)?.ext, { _app: { pinned: true } }, "ext in sessions/list summary");
      equal(phone.engine.list().find((s) => s.id === session)?.ext, { _app: { pinned: true } }, "ext in sessions/changed summary");
      await phone.call("session/set_meta", { session, ext: { _app: null } });
      equal(phone.snapshot(session).session.ext, undefined, "ext removed");
      const withoutExt = (await phone.call("sessions/list", {})) as { sessions: { id: string; ext?: unknown }[] };
      equal(withoutExt.sessions.find((s) => s.id === session)?.ext, undefined, "ext cleared from sessions/list summary");
      equal(phone.engine.list().find((s) => s.id === session)?.ext, undefined, "ext cleared from sessions/changed summary");
      await phone.call("session/set_meta", { session, archived: true });
      check(phone.snapshot(session).session.archived_at !== undefined, "archived");
      await world.advance(300);
      const active = (await phone.call("sessions/list", {})) as { sessions: { id: string }[] };
      check(!active.sessions.some((s) => s.id === session), "not in the default list");
      const archived = (await phone.call("sessions/list", { archived: "archived" })) as { sessions: { id: string }[] };
      check(
        archived.sessions.some((s) => s.id === session),
        "in the archived list",
      );
    },
  }),
];
