import { describe, expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed, TAIL_TURNS } from "../src/renderer/src/data/feed";
import { SessionFeeds } from "../src/renderer/src/data/feeds";
import { startHubData } from "../src/renderer/src/data/hub";
import { confirmRewind, previewRewind } from "../src/renderer/src/data/session-actions";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { localDevices, scoped } from "../src/renderer/src/data/view";
import { terminalDisplay } from "../src/renderer/src/detail/terminal-grid";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

/** The mock hub's sample sessions (tools/mock-hub/src/seed.ts). */
const S = {
  permission: "0190a8f0-0000-7000-8000-000000000201",
  shell: "0190a8f0-0000-7000-8000-000000000202",
  working: "0190a8f0-0000-7000-8000-000000000203",
  idle: "0190a8f0-0000-7000-8000-000000000204",
  question: "0190a8f0-0000-7000-8000-000000000205",
  error: "0190a8f0-0000-7000-8000-000000000206",
  form: "0190a8f0-0000-7000-8000-000000000207",
  plan: "0190a8f0-0000-7000-8000-000000000208",
} as const;

/** One mock domain, connected, with the session page's feed on it. */
async function setup() {
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  const ctx = { hubId: HUB_ID, deviceName: (id: string) => runtime.store.getState().domains[HUB_ID]?.data.devices[id]?.name ?? "" };
  const view = () => {
    const s = feed.store.getState();
    return s.snapshot ? timelineOf(s.snapshot, { ...ctx, writable: s.phase === "live" }, s.status) : undefined;
  };
  const link = () => {
    const l = runtime.link(HUB_ID);
    if (!l) throw new Error("no link");
    return l;
  };
  const prompt = async (session: string, text: string, n: number) => {
    const sent = link().command({ method: "session/prompt", params: { session, input_id: `0190a8f0-0000-7000-8000-${String(n).padStart(12, "0")}`, parts: [{ type: "text", text }] } });
    await wire.settle();
    return sent;
  };
  const open = async (id: string, terminal = false) => {
    feed.open(HUB_ID, id, terminal);
    await wire.settle();
    return view();
  };
  return { wire, bridge, runtime, feed, view, link, prompt, open };
}

describe("the session on screen", () => {
  test("opening it subscribes and shows its conversation; closing lets it go", async () => {
    const h = await setup();
    const v = await h.open(S.idle);
    expect(h.feed.store.getState().phase).toBe("live");
    expect(v?.transcript.turns.length).toBeGreaterThan(0);
    const turn = v?.transcript.turns[0];
    expect(turn?.from.kind).toBe("you");
    expect(turn?.text).not.toBe("");
    expect(turn?.reply?.length).toBeGreaterThan(0);
    expect(turn?.took).toBeNumber();
    h.feed.close();
    await h.wire.settle();
    expect(h.wire.methods).toContain("session/unsubscribe");
    expect(h.feed.store.getState().open).toBeNull();
  });

  test("a permission waiting on you is the card, with the command it asks to run", async () => {
    const h = await setup();
    const v = await h.open(S.permission);
    expect(v?.transcript.pending?.kind).toBe("permission");
    expect(v?.card?.kind).toBe("permission");
    if (v?.transcript.pending?.kind !== "permission") throw new Error("no card");
    expect(v.transcript.pending.command).not.toBe("");
  });

  test("a question, a form and a plan are cards of their own kind; the plan is in the conversation too", async () => {
    const h = await setup();
    const q = await h.open(S.question);
    expect(q?.transcript.pending?.kind).toBe("question");
    if (q?.transcript.pending?.kind === "question") expect(q.transcript.pending.questions[0]?.options.length).toBeGreaterThan(0);
    const f = await h.open(S.form);
    expect(f?.transcript.pending?.kind).toBe("form");
    if (f?.transcript.pending?.kind === "form") expect(f.transcript.pending.fields.map((x) => x.type)).toContain("boolean");
    const p = await h.open(S.plan);
    expect(p?.transcript.pending?.kind).toBe("plan");
    expect(p?.transcript.turns.some((t) => t.reply?.some((b) => "plan" in b))).toBe(true);
  });

  test("a working session has its turn running and the working line; one that failed has its error", async () => {
    const h = await setup();
    const w = await h.open(S.working);
    expect(w?.transcript.working).toBeDefined();
    expect(w?.transcript.turns.at(-1)?.live).toBe(true);
    expect(w?.transcript.turns.at(-1)?.steps?.[0]?.tool).toBe("run");
    const e = await h.open(S.error);
    // The failed turn holds its inline error card; the tail fallback hides while that turn already shows it.
    expect(e?.transcript.turns.at(-1)?.reply).toEqual([{ error: { code: "auth", detail: ["Sign-in expired on Mac mini"] } }]);
    expect(e?.transcript.error).toBeUndefined();
  });

  test("what happens next arrives as it happens: a message and the agent's reply", async () => {
    const h = await setup();
    const before = (await h.open(S.idle))?.transcript.turns.length ?? 0;
    await h.prompt(S.idle, "hello there", 1);
    const v = h.view();
    expect(v?.transcript.turns).toHaveLength(before + 1);
    const last = v?.transcript.turns.at(-1);
    expect(last?.text).toBe("hello there");
    expect(last?.from).toMatchObject({ kind: "you", device: h.runtime.store.getState().domains[HUB_ID]?.data.devices[MOCK_DEFAULTS.deviceMbpId]?.name });
    // Sent from this window's own device: known by its id, so the bubble does not name it.
    const from = last?.from;
    expect(from?.kind === "you" && from.deviceId !== undefined && localDevices(h.runtime.store.getState()).has(from.deviceId)).toBe(true);
    expect(JSON.stringify(last?.reply)).toContain("echo: hello there");
    expect(v?.turnIds.at(-1)).toBeString();
  });

  test("the link going keeps the conversation on screen; a new link subscribes again", async () => {
    const h = await setup();
    await h.open(S.idle);
    const shown = h.view()?.transcript.turns.length;
    h.wire.drop();
    expect(h.feed.store.getState().phase).toBe("away");
    expect(h.view()?.transcript.turns.length).toBe(shown);
    const subscribes = h.wire.methods.filter((m) => m === "session/subscribe").length;
    h.bridge.open();
    await h.wire.settle();
    expect(h.wire.methods.filter((m) => m === "session/subscribe").length).toBe(subscribes + 1);
    expect(h.feed.store.getState().phase).toBe("live");
    expect(h.view()?.transcript.turns.length).toBe(shown);
  });

  test("confirm trims just the previewed turns, then reset replaces the loaded window without hiding it", async () => {
    const h = await setup();
    for (let n = 1; n <= TAIL_TURNS + 4; n++) await h.prompt(S.idle, `message ${n}`, n);
    await h.open(S.idle);
    const read = h.feed.older();
    await h.wire.settle();
    await read;
    const before = h.feed.store.getState().snapshot;
    const target = before?.turns.at(-2)?.id;
    if (!before || !target) throw new Error("missing turns");
    const key = scoped(HUB_ID, S.idle);
    const preparing = previewRewind(h.runtime, key, target);
    await h.wire.settle();
    const preview = await preparing;
    const kept = before.turns.slice(0, -2).map((t) => t.id);
    const phases: string[] = [];
    h.feed.store.subscribe((state) => phases.push(state.phase));
    h.wire.requests.length = 0;
    const confirming = confirmRewind(h.runtime, key, preview, "keep", { idempotencyKey: "0190a8f0-0000-7000-8000-000000000101", feeds: h.feed });
    await h.wire.settle();
    await confirming;
    expect(h.wire.requests.map((r) => r.method)).toEqual(["session/rewind"]);
    expect(h.view()?.turnIds).toEqual(kept);
    // A status update can still read the old engine snapshot before the reset.
    h.feed.onEngine(HUB_ID, { type: "session_changed", session: S.idle });
    expect(h.view()?.turnIds).toEqual(kept);
    expect(h.feed.store.getState().snapshot?.cursor.epoch).toBe(before.cursor.epoch);
    h.feed.onEngine(HUB_ID, { type: "resync", session: S.idle, reason: "rewound" });
    expect(h.view()?.turnIds).toEqual(kept);
    await h.wire.settle();
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe" || r.method === "session/history")).toEqual([
      { method: "session/subscribe", params: { session: S.idle, tail_turns: before.turns.length } },
    ]);
    expect(phases.every((p) => p === "live")).toBe(true);
    expect(h.feed.store.getState().snapshot?.cursor.epoch).toBe(before.cursor.epoch + 1);
    expect(h.view()?.turnIds).toEqual(kept);
  });

  test("a remote rewind refreshes the loaded turns and keeps the terminal attached", async () => {
    const h = await setup();
    await h.open(S.idle, true);
    for (let n = 1; n <= TAIL_TURNS + 2; n++) await h.prompt(S.idle, `message ${n}`, n);
    const before = h.feed.store.getState().snapshot;
    h.feed.onEngine(HUB_ID, { type: "resync", session: S.idle, reason: "rewound" });
    expect(h.feed.store.getState().phase).toBe("live");
    expect(h.feed.store.getState().snapshot).toBe(before);
    await h.wire.settle();
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe").at(-1)?.params).toEqual({ session: S.idle, tail_turns: TAIL_TURNS + 3, terminal: true });
  });

  test("a late rewind reply cannot trim another session or the replacement epoch", async () => {
    const h = await setup();
    await h.open(S.idle);
    const record = h.wire.hub.state.sessions.get(S.idle);
    const turn = record?.turns[0];
    if (!record || !turn) throw new Error("missing turn");
    const epoch = record.epoch++;
    h.feed.onEngine(HUB_ID, { type: "resync", session: S.idle, reason: "rewound" });
    await h.wire.settle();
    const latest = h.feed.store.getState().snapshot;
    h.feed.confirmedRewind(HUB_ID, S.idle, epoch, [turn.id]);
    expect(h.feed.store.getState().snapshot).toBe(latest);
    await h.open(S.working);
    const other = h.feed.store.getState().snapshot;
    h.feed.confirmedRewind(HUB_ID, S.idle, record.epoch, [turn.id]);
    expect(h.feed.store.getState().snapshot).toBe(other);
    h.feed.open(HUB_ID, S.idle);
    expect(h.feed.store.getState().snapshot?.turns).toHaveLength(0);
    await h.wire.settle();
  });

  test.each([
    [3, 20],
    [1003, 1000],
  ])("a fork of %i turns only sizes the child's first snapshot", async (kept, expected) => {
    const h = await setup();
    h.feed.expectFork(HUB_ID, S.idle, kept);
    await h.open(S.working);
    await h.open(S.idle);
    h.feed.resubscribe();
    await h.wire.settle();
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe").map((r) => r.params)).toEqual([
      { session: S.working, tail_turns: TAIL_TURNS },
      { session: S.idle, tail_turns: expected },
      { session: S.idle, tail_turns: TAIL_TURNS },
    ]);
  });

  test("older turns come a page at a time", async () => {
    const h = await setup();
    for (let n = 1; n <= TAIL_TURNS + 2; n++) await h.prompt(S.idle, `message ${n}`, n);
    const v = await h.open(S.idle);
    expect(v?.transcript.turns).toHaveLength(TAIL_TURNS);
    expect(h.feed.store.getState().snapshot?.has_more_before).toBe(true);
    const read = h.feed.older();
    expect(h.feed.store.getState().older).toBe(true);
    await h.feed.older();
    await h.wire.settle();
    await read;
    expect(h.wire.methods.filter((m) => m === "session/history")).toHaveLength(1);
    expect(h.feed.store.getState().older).toBe(false);
    expect(h.view()?.transcript.turns.length).toBe(TAIL_TURNS + 3);
    expect(h.feed.store.getState().snapshot?.has_more_before).toBe(false);
  });

  test("a page of older turns goes above: the turns shown keep who they are, so the reading place stays", async () => {
    const h = await setup();
    for (let n = 1; n <= TAIL_TURNS + 2; n++) await h.prompt(S.idle, `message ${n}`, n);
    const keys = (await h.open(S.idle))?.transcript.turns.map((t) => t.key);
    expect(new Set(keys).size).toBe(TAIL_TURNS);
    const read = h.feed.older();
    await h.wire.settle();
    await read;
    expect(
      h
        .view()
        ?.transcript.turns.slice(-TAIL_TURNS)
        .map((t) => t.key),
    ).toEqual(keys ?? []);
  });

  test("returning to chat restores browsed pages immediately and replays only missed events", async () => {
    const h = await setup();
    for (let n = 1; n <= TAIL_TURNS; n++) await h.prompt(S.idle, `message ${n}`, n);
    await h.open(S.idle);
    const read = h.feed.older();
    await h.wire.settle();
    await read;
    const saved = h.feed.store.getState().snapshot;
    expect(saved?.turns).toHaveLength(TAIL_TURNS + 1);
    await h.open(S.working);
    await h.prompt(S.idle, "while away", 100);
    h.wire.requests.length = 0;
    h.feed.open(HUB_ID, S.idle);
    expect(h.feed.store.getState().snapshot).toBe(saved);
    expect(h.feed.store.getState().phase).toBe("loading");
    await h.wire.settle();
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe" || r.method === "session/history")).toEqual([
      { method: "session/subscribe", params: { session: S.idle, tail_turns: TAIL_TURNS + 1, after: saved?.cursor } },
    ]);
    expect(h.feed.store.getState().phase).toBe("live");
    expect(h.view()?.transcript.turns).toHaveLength(TAIL_TURNS + 2);
    expect(h.view()?.transcript.turns.at(-1)?.text).toBe("while away");
  });

  test("returning before unsubscribe finishes keeps the replay base and releases the old terminal", async () => {
    const h = await setup();
    await h.open(S.idle, true);
    const saved = h.feed.store.getState().snapshot;
    h.feed.open(HUB_ID, S.working);
    h.feed.open(HUB_ID, S.idle);
    expect(h.feed.store.getState().snapshot).toBe(saved);
    expect(h.feed.store.getState().terminal).toBeUndefined();
    await h.wire.settle();
    expect(h.link().engine?.session(S.idle)?.cursor).toEqual(saved?.cursor);
    expect(h.feed.store.getState().phase).toBe("live");
    await h.prompt(S.idle, "still live", 42);
    expect(h.view()?.transcript.turns.at(-1)?.text).toBe("still live");
  });

  test("a changed epoch replaces cached history and an old permission cannot be answered during catch-up", async () => {
    const h = await setup();
    const original = await h.open(S.permission);
    expect(original?.card).toBeDefined();
    await h.open(S.idle);
    const record = h.wire.hub.state.sessions.get(S.permission);
    if (!record) throw new Error("no session");
    record.epoch++;
    record.interactions = [];
    record.turns = [];
    record.items = [];
    h.feed.open(HUB_ID, S.permission);
    expect(h.view()?.transcript.turns.length).toBeGreaterThan(0);
    expect(h.view()?.card).toBeUndefined();
    await h.wire.settle();
    expect(h.feed.store.getState().snapshot?.cursor.epoch).toBe(record.epoch);
    expect(h.view()?.transcript.turns).toHaveLength(0);
    expect(h.view()?.card).toBeUndefined();
    expect(h.wire.methods).not.toContain("interaction/respond");
  });

  test("cached chats survive an outage but not leaving their domain", async () => {
    const h = await setup();
    await h.open(S.idle);
    const saved = h.feed.store.getState().snapshot;
    await h.open(S.working);
    h.wire.drop();
    h.feed.open(HUB_ID, S.idle);
    expect(h.feed.store.getState().phase).toBe("away");
    expect(h.feed.store.getState().snapshot).toBe(saved);
    h.bridge.open();
    await h.wire.settle();
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe").at(-1)?.params).toMatchObject({ session: S.idle, after: saved?.cursor });
    expect(h.feed.store.getState().phase).toBe("live");
    await h.runtime.forget(HUB_ID);
    expect(h.feed.store.getState().snapshot).toBeUndefined();
    h.feed.open(HUB_ID, S.working);
    expect(h.feed.store.getState().snapshot).toBeUndefined();
  });

  test("the terminal: the screen so far, then what you type echoed back", async () => {
    const h = await setup();
    const screen: string[] = [];
    h.feed.onScreen((bytes) => screen.push(utf8Decode(bytes)));
    await h.open(S.shell, true);
    const terminal = h.feed.store.getState().terminal;
    expect(terminal?.channel).toBeNumber();
    expect(screen.length).toBeGreaterThan(0);
    h.feed.type(utf8Encode("ls\r"));
    await h.wire.settle();
    expect(screen.join("")).toContain("ls");
  });
});

describe("the terminal of the session on screen", () => {
  /** What reached one screen, as text, and the requests that went out. */
  async function shell(terminal: boolean) {
    const h = await setup();
    const screen: string[] = [];
    const off = h.feed.onScreen((bytes) => screen.push(utf8Decode(bytes)));
    await h.open(S.shell, terminal);
    const count = (method: string) => h.wire.methods.filter((m) => m === method).length;
    return { ...h, screen, off, count };
  }

  test("a LAN offer waits for a pending message and keeps the terminal receiving input", async () => {
    const h = await setup();
    await h.open(S.idle);
    const offer = () => h.link().onState({ kind: "connected", link: h.wire.link, addr: "relay:1", lanCandidate: 2 });
    const sent = h.prompt(S.idle, "send once", 99);
    offer();
    await sent;
    expect(h.wire.methods.filter((m) => m === "session/prompt")).toHaveLength(1);
    const shellView = await shell(true);
    shellView.link().onState({ kind: "connected", link: shellView.wire.link, addr: "relay:1", lanCandidate: 2 });
    shellView.feed.type(utf8Encode("echo kept\r"));
    await shellView.wire.settle();
    expect(shellView.screen.join("")).toContain("echo kept");
    expect(shellView.count("initialize")).toBe(1);
  });

  test("a new picture on a new channel is drawn even when it comes in the same read as the answer naming the channel", async () => {
    const h = await shell(true);
    const first = h.feed.store.getState().terminal?.channel;
    h.feed.type(utf8Encode("echo one\r"));
    await h.wire.settle();
    h.screen.length = 0;
    h.wire.coalesce = true;
    const redraw = h.feed.redraw();
    await h.wire.settle();
    await redraw;
    const next = h.feed.store.getState().terminal?.channel;
    expect(next).not.toBe(first);
    expect(h.screen[0]?.startsWith("\x1bc")).toBe(true);
    expect(h.screen.join("")).toContain("echo one");
    // Keys go on the new channel.
    h.feed.type(utf8Encode("echo two\r"));
    await h.wire.settle();
    expect(h.screen.join("")).toContain("echo two");
  });

  test("turning to the terminal attaches it without reading the conversation again; it stays attached when turning back", async () => {
    const h = await shell(false);
    const subscribes = h.count("session/subscribe");
    expect(h.feed.store.getState().terminal).toBeUndefined();
    expect(h.screen).toEqual([]);
    h.feed.open(HUB_ID, S.shell, true);
    await h.wire.settle();
    expect(h.count("session/subscribe")).toBe(subscribes);
    expect(h.count("terminal/attach")).toBe(1);
    expect(h.screen[0]?.startsWith("\x1bc")).toBe(true);
    // Back to the conversation: nothing is detached, output keeps coming and is kept.
    h.feed.open(HUB_ID, S.shell, false);
    h.feed.type(utf8Encode("kept\r"));
    await h.wire.settle();
    expect(h.wire.methods).not.toContain("terminal/detach");
    // A screen that comes up again draws at once from what came since the picture, without asking for one.
    const later: string[] = [];
    h.feed.onScreen((bytes) => later.push(utf8Decode(bytes)));
    expect(later[0]?.startsWith("\x1bc")).toBe(true);
    expect(later.join("")).toContain("kept");
    expect(h.count("terminal/attach")).toBe(1);
  });

  const light = terminalDisplay("light", { width: 1192, height: 846 }, 149, 47, 1)!;
  const dark = terminalDisplay("dark", { width: 1192, height: 846 }, 149, 47, 1)!;
  const retina = terminalDisplay("dark", { width: 1190, height: 833 }, 140, 45, 2)!;

  test("take control with the measured display, then send only the newest size and display while dragging", async () => {
    const h = await setup();
    h.feed.open(HUB_ID, S.shell, true);
    h.feed.resize(132, 40, light);
    expect(h.wire.methods).not.toContain("terminal/take_control");
    await h.wire.settle();
    expect(h.feed.store.getState().terminal).toMatchObject({ cols: 132, rows: 40 });
    h.feed.resize(132, 40, light);
    h.feed.resize(100, 30, light);
    h.feed.resize(101, 30, light);
    h.feed.resize(102, 30, dark);
    const requests = () => h.wire.requests.filter((r) => r.method.startsWith("terminal/"));
    expect(requests()).toHaveLength(2);
    await h.wire.settle();
    expect(requests()).toEqual([
      { method: "terminal/take_control", params: { session: S.shell, cols: 132, rows: 40, display: light } },
      { method: "terminal/resize", params: { session: S.shell, cols: 100, rows: 30, display: light } },
      { method: "terminal/resize", params: { session: S.shell, cols: 102, rows: 30, display: dark } },
    ]);
  });

  test("unchanged rows and columns still report the first display, a theme switch and a new pixel grid", async () => {
    const h = await shell(true);
    const { cols, rows, channel } = h.feed.store.getState().terminal!;
    for (const display of [light, dark, retina, { ...retina }]) {
      h.feed.resize(cols, rows, display);
      await h.wire.settle();
    }
    expect(light).toMatchObject({ cell: [8, 18] });
    expect(retina).toMatchObject({ cell: [17, 37] });
    expect(dark.bg).not.toBe(light.bg);
    expect(h.count("terminal/take_control")).toBe(1);
    expect(h.wire.requests.filter((r) => r.method === "terminal/resize").map((r) => r.params)).toEqual([dark, retina].map((display) => ({ session: S.shell, cols, rows, display })));
    h.feed.onEngine(HUB_ID, { type: "terminal_state", state: { channel, cols, rows, controller: { kind: "client", conn: "another" } } });
    h.feed.resize(cols, rows, light);
    await h.wire.settle();
    expect(h.count("terminal/resize")).toBe(2);
    expect(h.count("terminal/take_control")).toBe(1);
    h.feed.open(HUB_ID, S.shell, false);
    h.wire.drop();
    h.wire.connect();
    await h.wire.settle();
    expect(h.count("terminal/take_control")).toBe(1);
    h.feed.open(HUB_ID, S.shell, true);
    h.feed.resize(cols, rows, light);
    await h.wire.settle();
    expect(h.count("terminal/take_control")).toBe(2);
  });
});

describe("several sessions on screen", () => {
  /** The same domain with a feed for each session shown. */
  async function several() {
    const wire = new MockWire();
    const bridge = new MockBridge(wire, domainInfo());
    const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    const feeds = new SessionFeeds(runtime);
    runtime.onEngine((hubId, output) => feeds.onEngine(hubId, output));
    await runtime.refresh();
    await wire.settle();
    const show = async (...shown: readonly (readonly [string, boolean?])[]) => {
      feeds.show(shown.map(([id, terminal = false]) => ({ hubId: HUB_ID, id, terminal })));
      await wire.settle();
    };
    const state = (id: string) => feeds.of(scoped(HUB_ID, id))?.store.getState();
    const prompt = async (session: string, text: string, n: number) => {
      const sent = runtime
        .link(HUB_ID)
        ?.command({ method: "session/prompt", params: { session, input_id: `0190a8f0-0000-7000-8000-${String(n).padStart(12, "0")}`, parts: [{ type: "text", text }] } });
      await wire.settle();
      await sent;
    };
    const sent = (method: string) => wire.requests.filter((r) => r.method === method).map((r) => (r.params as { session?: string }).session);
    return { wire, bridge, runtime, feeds, show, state, prompt, sent };
  }

  test("each has its own conversation, and what happens in one leaves the other alone", async () => {
    const h = await several();
    await h.show([S.idle], [S.working]);
    expect(h.sent("session/subscribe")).toEqual([S.idle, S.working]);
    expect(h.state(S.idle)?.phase).toBe("live");
    expect(h.state(S.working)?.phase).toBe("live");
    const other = h.state(S.working);
    await h.prompt(S.idle, "only here", 1);
    expect(JSON.stringify(h.state(S.idle)?.snapshot?.items)).toContain("only here");
    expect(h.state(S.working)).toBe(other);
  });

  test("closing one keeps the other subscribed; the same session shown twice is subscribed once", async () => {
    const h = await several();
    await h.show([S.idle], [S.working], [S.idle]);
    expect(h.sent("session/subscribe")).toEqual([S.idle, S.working]);
    await h.show([S.idle]);
    expect(h.sent("session/unsubscribe")).toEqual([S.working]);
    expect(h.state(S.working)).toBeUndefined();
    await h.show([S.idle], [S.working]);
    expect(h.sent("session/subscribe")).toEqual([S.idle, S.working, S.working]);
    await h.show();
    expect(h.sent("session/unsubscribe")).toEqual([S.working, S.idle, S.working]);
  });

  test("two terminals: keys and screens stay with their own session", async () => {
    const h = await several();
    await h.show([S.shell, true], [S.idle, true]);
    const [shell, idle] = [h.feeds.of(scoped(HUB_ID, S.shell)), h.feeds.of(scoped(HUB_ID, S.idle))];
    const screens = { shell: "", idle: "" };
    shell?.onScreen((bytes) => (screens.shell += utf8Decode(bytes)));
    idle?.onScreen((bytes) => (screens.idle += utf8Decode(bytes)));
    expect(shell?.store.getState().terminal?.channel).not.toBe(idle?.store.getState().terminal?.channel);
    shell?.type(utf8Encode("echo shell only\r"));
    await h.wire.settle();
    expect(screens.shell).toContain("echo shell only");
    expect(screens.idle).not.toContain("echo shell only");
    // Turning one back to its conversation keeps the other's terminal as it is.
    await h.show([S.shell, true], [S.idle]);
    expect(h.wire.methods.filter((m) => m === "terminal/attach")).toHaveLength(0);
    expect(shell?.store.getState().terminal).toBeDefined();
  });

  test("a link that comes back subscribes every session again, each with its terminal", async () => {
    const h = await several();
    await h.show([S.shell, true], [S.idle]);
    h.wire.drop();
    expect(h.state(S.shell)?.phase).toBe("away");
    expect(h.state(S.idle)?.phase).toBe("away");
    h.wire.requests.length = 0;
    h.bridge.open();
    await h.wire.settle();
    expect(h.wire.requests.filter((r) => r.method === "session/subscribe").map((r) => r.params)).toMatchObject([{ session: S.shell, terminal: true }, { session: S.idle }]);
    expect(h.state(S.shell)?.phase).toBe("live");
    expect(h.state(S.idle)?.phase).toBe("live");
    // The feed of a session no longer shown takes no part in it.
    await h.show([S.idle]);
    h.wire.drop();
    h.wire.requests.length = 0;
    h.bridge.open();
    await h.wire.settle();
    expect(h.sent("session/subscribe")).toEqual([S.idle]);
  });

  test("a rewind confirmed late reaches its own session, on screen or closed since", async () => {
    const h = await several();
    await h.prompt(S.idle, "one more", 1);
    await h.show([S.idle], [S.working]);
    const before = h.state(S.idle)?.snapshot;
    const last = before?.turns.at(-1)?.id;
    if (!before || !last) throw new Error("missing turns");
    const working = h.state(S.working)?.snapshot;
    h.feeds.confirmedRewind(HUB_ID, S.idle, before.cursor.epoch, [last]);
    expect(h.state(S.idle)?.snapshot?.turns).toHaveLength(before.turns.length - 1);
    expect(h.state(S.working)?.snapshot).toBe(working);
    const other = working?.turns.at(-1)?.id;
    if (!working || !other) throw new Error("missing turns");
    await h.show([S.idle]);
    h.feeds.confirmedRewind(HUB_ID, S.working, working.cursor.epoch, [other]);
    h.feeds.show([S.idle, S.working].map((id) => ({ hubId: HUB_ID, id, terminal: false })));
    expect(h.state(S.working)?.snapshot?.turns).toHaveLength(working.turns.length - 1);
    await h.wire.settle();
  });

  test("leaving a domain closes its sessions and forgets them", async () => {
    const h = await several();
    await h.show([S.idle], [S.working]);
    await h.runtime.forget(HUB_ID);
    expect(h.state(S.idle)?.open).toBeNull();
    expect(h.state(S.working)?.snapshot).toBeUndefined();
  });
});
