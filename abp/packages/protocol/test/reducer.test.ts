import { describe, expect, test } from "bun:test";

import {
  applyEnvelope,
  applySessionPatch,
  compareCursors,
  diffSession,
  type Event,
  type EventEnvelope,
  expandTurn,
  type Interaction,
  type Item,
  type KnownEvent,
  mergeExt,
  mergeHistory,
  mergeStatus,
  type PendingInput,
  reduceEvent,
  type Session,
  type SessionSnapshot,
  SnapshotDraft,
  type Turn,
} from "../src/index.js";

const AT = "2026-01-01T00:00:00.000Z";
const session: Session = {
  id: "s1",
  agent: { id: "example", support: "supported" },
  source: "terminal",
  state: { presence: "live", activity: "idle", since: AT, fresh: true },
  capabilities: {},
  created_at: AT,
  updated_at: AT,
  last_activity_at: AT,
};
const base = (): SessionSnapshot => ({ session, cursor: { epoch: 1, seq: 0 }, turns: [], items: [], interactions: [], inputs: [], has_more_before: false });
const turn = (id: string, pos: number): Turn => ({ id, pos, initiator: { kind: "user" }, status: "running", started_at: AT });
const item = (id: string, turnId: string, pos: number, rev = 1, text = id): Item => ({
  id,
  turn: turnId,
  pos,
  rev,
  actor: { kind: "agent" },
  created_at: AT,
  final: true,
  fallback: text,
  body: { type: "agent_message", text },
  source: { decoder: "x", decoder_version: "1", channel: "transcript" },
});
const interaction = (id: string, turnId: string, state: Interaction["state"], rev = 1): Interaction => ({
  id,
  occurrence: `${id}#1`,
  rev,
  turn: turnId,
  kind: "permission",
  title: "?",
  prompt: "?",
  options: [],
  state,
  answerable: ["client"],
  created_at: AT,
  source: { decoder: "x", decoder_version: "1", channel: "hook" },
});
const input = (id: string, state: PendingInput["state"], rev = 1): PendingInput => ({ id, rev, kind: "prompt", parts: [{ type: "text", text: id }], state, created_at: AT, updated_at: AT });
const env = (seq: number, event: Event, epoch = 1): EventEnvelope => ({ session: "s1", epoch, seq, event });

function apply(snapshot: SessionSnapshot, ...events: Event[]): SessionSnapshot {
  let s = snapshot;
  for (const event of events) {
    const r = applyEnvelope(s, env(s.cursor.seq + 1, event, s.cursor.epoch));
    if (r.kind !== "applied") throw new Error(r.kind);
    s = r.snapshot;
  }
  return s;
}

describe("numbering", () => {
  test("the epoch is compared first: another epoch is never a duplicate", () => {
    const s = apply(base(), { type: "turn_started", turn: turn("t1", 1) });
    expect(applyEnvelope(s, env(1, { type: "turn_started", turn: turn("t1", 1) })).kind).toBe("duplicate");
    expect(applyEnvelope(s, env(3, { type: "turn_started", turn: turn("t2", 3) }))).toEqual({ kind: "gap", expected: { epoch: 1, seq: 2 }, got: { epoch: 1, seq: 3 } });
    expect(applyEnvelope(s, env(1, { type: "turn_started", turn: turn("t1", 1) }, 2))).toEqual({ kind: "epoch_changed", expected: 1, got: 2 });
    expect(compareCursors({ epoch: 2, seq: 1 }, { epoch: 1, seq: 9 })).toBeGreaterThan(0);
  });

  test("unknown events advance the cursor and change nothing", () => {
    const s = apply(base(), { type: "_vendor.future", anything: 1 });
    expect(s.cursor.seq).toBe(1);
    expect(s.turns).toEqual([]);
  });
});

describe("session patches", () => {
  test("absent fields stay, null clears, values replace whole fields; ext merges by namespace", () => {
    const withTitle = applySessionPatch({ ...session, ext: { _a: 1, _b: 2 } }, { title: "T", ext: { _a: null, _c: 3 } });
    expect([withTitle.title, withTitle.ext]).toEqual(["T", { _b: 2, _c: 3 }]);
    const cleared = applySessionPatch(withTitle, { title: null, state: { presence: "exited", activity: "idle", since: AT, fresh: false } });
    expect(cleared.title).toBeUndefined();
    expect(cleared.state).toEqual({ presence: "exited", activity: "idle", since: AT, fresh: false });
    expect(applySessionPatch(cleared, diffSession(cleared, withTitle))).toEqual(withTitle);
    expect(mergeExt({ _a: 1 }, { _a: null })).toBeUndefined();
  });

  test("transient status merges field by field; null clears", () => {
    const s = mergeStatus({ session: "s1", typing: { where: "local" }, progress: 5 }, { session: "s1", typing: null, input_draft: true });
    expect(s).toEqual({ session: "s1", progress: 5, input_draft: true });
  });
});

/** Upserting by `pos` the slow way: replace an entry with the same id, then insert after the entries whose pos is not greater. */
function upsertByPosSlow<T extends { id: string; pos: number }>(list: readonly T[], value: T): T[] {
  const out = list.filter((x) => x.id !== value.id);
  let at = out.length;
  while (at > 0 && out[at - 1]!.pos > value.pos) at--;
  out.splice(at, 0, value);
  return out;
}

describe("timeline", () => {
  test("items are kept by pos, replaced only by a higher rev; updates of turns that are not loaded are ignored", () => {
    let s = apply(base(), { type: "turn_started", turn: turn("t1", 1) }, { type: "item_added", item: item("b", "t1", 3) }, { type: "item_added", item: item("a", "t1", 2) });
    expect(s.items.map((i) => i.id)).toEqual(["a", "b"]);
    s = apply(s, { type: "item_updated", item: item("a", "t1", 2, 2, "new") }, { type: "item_updated", item: item("a", "t1", 2, 1, "old") });
    expect((s.items[0]!.body as { text: string }).text).toBe("new");
    s = apply(s, { type: "item_updated", item: item("z", "elsewhere", 1, 5) });
    expect(s.items.map((i) => i.id)).toEqual(["a", "b"]);
  });

  test("open interactions are kept wherever they are; ended ones only for loaded turns", () => {
    let s = apply(base(), { type: "interaction_updated", interaction: interaction("p", "old", "pending") });
    expect(s.interactions.map((i) => i.id)).toEqual(["p"]);
    s = apply(s, { type: "interaction_updated", interaction: interaction("q", "old", "resolved") });
    expect(s.interactions.map((i) => i.id)).toEqual(["p"]);
    s = apply(s, { type: "interaction_updated", interaction: interaction("p", "old", "resolved", 2) });
    expect(s.interactions[0]!.state).toBe("resolved");
  });

  test("pending inputs leave the snapshot once they are over", () => {
    let s = apply(base(), { type: "input_updated", input: input("i1", "queued") }, { type: "input_updated", input: input("i2", "sending") });
    s = apply(s, { type: "input_updated", input: input("i1", "delivered", 2) }, { type: "input_updated", input: input("i2", "unknown", 2) });
    expect(s.inputs.map((i) => [i.id, i.state])).toEqual([["i2", "unknown"]]);
  });

  test("history pages go in front, keeping the newer rev; an expanded turn replaces its fold", () => {
    let s = apply(base(), { type: "turn_started", turn: turn("t2", 10) }, { type: "item_added", item: item("x", "t2", 11, 2, "live") });
    s = { ...s, has_more_before: true, before: "1.10", folds: [{ turn: "t1", hidden_items: 1, tool_counts: {} }] };
    s = mergeHistory(s, { turns: [turn("t1", 1)], items: [item("u", "t1", 2), item("x", "t2", 11, 1, "old")], interactions: [], has_more_before: false });
    expect(s.turns.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(s.items.map((i) => [i.id, (i.body as { text: string }).text])).toEqual([
      ["u", "u"],
      ["x", "live"],
    ]);
    expect([s.has_more_before, s.before]).toEqual([false, undefined]);
    s = expandTurn(s, { turn: turn("t1", 1), items: [item("u", "t1", 2), item("v", "t1", 3)], interactions: [] });
    expect(s.items.map((i) => i.id)).toEqual(["u", "v", "x"]);
    expect(s.folds).toBeUndefined();
  });

  test("a history page merges as upserting its turns and items one by one would, in one pass however long the timeline", () => {
    // The rule, written the slow way: each entry after the entries whose pos is not greater; known turns stay, items with a higher rev replace.
    const upsert = upsertByPosSlow;
    const slow = (s: SessionSnapshot, page: { turns: Turn[]; items: Item[] }) => {
      let turns = s.turns;
      for (const t of page.turns) if (!turns.some((x) => x.id === t.id)) turns = upsert(turns, t);
      let items = s.items;
      for (const i of page.items) {
        const known = items.find((x) => x.id === i.id);
        if (!known || i.rev > known.rev) items = upsert(items, i);
      }
      return [turns, items];
    };
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 2000; round++) {
      const sorted = rnd(10) > 0;
      const list = <T extends { pos: number }>(values: T[]) => (sorted ? values.sort((a, b) => a.pos - b.pos) : values);
      const unique = <T extends { id: string }>(values: T[]) => [...new Map(values.map((v) => [v.id, v])).values()];
      const s: SessionSnapshot = {
        ...base(),
        turns: list(unique(Array.from({ length: rnd(12) }, () => turn(`t${rnd(20)}`, rnd(15))))),
        items: list(unique(Array.from({ length: rnd(16) }, () => item(`i${rnd(25)}`, "t", rnd(15), 1 + rnd(3))))),
      };
      const page = { turns: Array.from({ length: rnd(6) }, () => turn(`t${rnd(20)}`, rnd(15))), items: Array.from({ length: rnd(10) }, () => item(`i${rnd(25)}`, "t", rnd(15), 1 + rnd(3))) };
      const merged = mergeHistory(s, { ...page, interactions: [], has_more_before: false });
      expect([merged.turns, merged.items]).toEqual(slow(s, page));
    }
    // 200 pages of 50 turns in front of 10 000: linear per page, not per entry.
    let long: SessionSnapshot = {
      ...base(),
      turns: Array.from({ length: 10_000 }, (_, n) => turn(`n${n}`, 10_000 + n)),
      items: Array.from({ length: 10_000 }, (_, n) => item(`m${n}`, `n${n}`, 10_000 + n)),
    };
    for (let p = 199; p >= 0; p--) {
      const turns = Array.from({ length: 50 }, (_, k) => turn(`o${p * 50 + k}`, p * 50 + k));
      long = mergeHistory(long, { turns, items: turns.map((t) => item(`p${t.pos}`, t.id, t.pos)), interactions: [], has_more_before: p > 0 });
    }
    expect([long.turns.length, long.turns.every((t, i) => i === 0 || long.turns[i - 1]!.pos <= t.pos)]).toEqual([20_000, true]);
  });

  test("the same snapshot and events give the same state", () => {
    const events: Event[] = [
      { type: "turn_started", turn: turn("t1", 1) },
      { type: "item_added", item: item("a", "t1", 2) },
      { type: "session_updated", patch: { title: "x" } },
    ];
    expect(apply(base(), ...events)).toEqual(apply(base(), ...events));
    expect(reduceEvent(base(), { type: "filtered", event_type: "item_added" })).toEqual(base());
  });
});

describe("a draft kept event by event", () => {
  /** The rules written the slow way, copying the lists for every event, as the reducer did before drafts. */
  const upsert = upsertByPosSlow;
  const slow = (s: SessionSnapshot, e: KnownEvent): SessionSnapshot => {
    switch (e.type) {
      case "turn_started":
        return { ...s, turns: upsert(s.turns, e.turn) };
      case "turn_updated": {
        const i = s.turns.findIndex((t) => t.id === e.turn.id);
        return i < 0 ? s : { ...s, turns: s.turns.map((t, k) => (k === i ? e.turn : t)) };
      }
      case "item_added":
      case "item_updated": {
        const known = s.items.find((x) => x.id === e.item.id);
        if (known ? e.item.rev <= known.rev : !s.turns.some((t) => t.id === e.item.turn)) return s;
        return { ...s, items: upsert(s.items, e.item) };
      }
      case "interaction_opened": {
        const i = s.interactions.findIndex((x) => x.id === e.interaction.id);
        if (i >= 0) return e.interaction.rev <= s.interactions[i]!.rev ? s : { ...s, interactions: s.interactions.map((x, k) => (k === i ? e.interaction : x)) };
        return !s.turns.some((t) => t.id === e.interaction.turn) && e.interaction.state !== "pending" ? s : { ...s, interactions: [...s.interactions, e.interaction] };
      }
      case "input_updated": {
        const i = s.inputs.findIndex((x) => x.id === e.input.id);
        if (i >= 0 && e.input.rev <= s.inputs[i]!.rev) return s;
        if (e.input.state === "delivered") return i < 0 ? s : { ...s, inputs: s.inputs.filter((_, k) => k !== i) };
        return { ...s, inputs: i < 0 ? [...s.inputs, e.input] : s.inputs.map((x, k) => (k === i ? e.input : x)) };
      }
      default:
        return s;
    }
  };

  test("applies events as copying the lists for each would, the same snapshot object until something changes", () => {
    let seed = 5;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const event = (): KnownEvent => {
      switch (rnd(6)) {
        case 0:
          return { type: "turn_started", turn: turn(`t${rnd(8)}`, rnd(20)) };
        case 1:
          return { type: "turn_updated", turn: { ...turn(`t${rnd(8)}`, rnd(20)), status: "completed" } };
        case 2:
        case 3:
          return { type: rnd(2) ? "item_added" : "item_updated", item: item(`i${rnd(12)}`, `t${rnd(8)}`, rnd(20), 1 + rnd(4), `v${rnd(9)}`) };
        case 4:
          return { type: "interaction_opened", interaction: interaction(`p${rnd(5)}`, `t${rnd(9)}`, rnd(2) ? "pending" : "resolved", 1 + rnd(4)) };
        default:
          return { type: "input_updated", input: input(`n${rnd(5)}`, rnd(2) ? "queued" : "delivered", 1 + rnd(4)) };
      }
    };
    for (let round = 0; round < 1500; round++) {
      const unique = <T extends { id: string; pos: number }>(values: T[]) => {
        const list = [...new Map(values.map((v) => [v.id, v])).values()];
        return rnd(5) > 0 ? list.sort((a, b) => a.pos - b.pos) : list;
      };
      const start: SessionSnapshot = {
        ...base(),
        turns: unique(Array.from({ length: rnd(6) }, () => turn(`t${rnd(8)}`, rnd(20)))),
        items: unique(Array.from({ length: rnd(8) }, () => item(`i${rnd(12)}`, `t${rnd(8)}`, rnd(20), 1 + rnd(3)))),
      };
      const draft = new SnapshotDraft(start);
      let expected = start;
      for (let seq = 1; seq <= 20; seq++) {
        const e = event();
        const published = draft.snapshot();
        expect(draft.apply(env(seq, e))).toEqual({ kind: "applied" });
        expected = { ...slow(expected, e), cursor: { epoch: 1, seq } };
        expect(draft.snapshot()).toEqual(expected);
        // Published snapshots are never changed afterwards.
        expect(published.cursor.seq).toBe(seq - 1);
        expect(applyEnvelope(published, env(seq, e))).toEqual({ kind: "applied", snapshot: expected });
      }
      expect(draft.snapshot()).toBe(draft.snapshot());
    }
  });

  test("an event costs the same however long the timeline: 20 000 turns of four events each", () => {
    const draft = new SnapshotDraft(base());
    let seq = 0;
    for (let n = 1; n <= 20_000; n++) {
      draft.apply(env(++seq, { type: "turn_started", turn: turn(`t${n}`, seq) }));
      draft.apply(env(++seq, { type: "item_added", item: item(`u${n}`, `t${n}`, seq) }));
      draft.apply(env(++seq, { type: "item_added", item: item(`a${n}`, `t${n}`, seq, 1, "draft") }));
      draft.apply(env(++seq, { type: "item_updated", item: item(`a${n}`, `t${n}`, seq - 1, 2, "final") }));
    }
    const s = draft.snapshot();
    expect([s.turns.length, s.items.length, s.items.at(-1)?.rev, s.cursor.seq]).toEqual([20_000, 40_000, 2, 80_000]);
  });
});
