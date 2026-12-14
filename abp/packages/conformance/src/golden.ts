import { type AgentDefinition, type Decoder, decoderName, formOfSource, resolveProfile, runDecoder } from "@agent-bridge/adapter";
import {
  type BridgeConfig,
  BridgeEngine,
  type BridgeInput,
  type BridgeOptions,
  type BridgeOutput,
  BridgeOutputSchema,
  type FileCursor,
  type SessionHead,
  Timeline,
  type TurnPage,
} from "@agent-bridge/bridge";
import { type EventEnvelope, type Interaction, type Item, type JsonValue, knownEvent, type RawRecord, type Session, type SessionSnapshot, SnapshotDraft, type Turn } from "@agent-bridge/protocol";
import { exportCast, parseCast, type TermEntry } from "@agent-bridge/raw";
import { compareLists, type Mismatch, type Outcome, outcome } from "./compare.js";
import { discoverFixtures, type Fixture, type FixtureFs, type FixtureId, type FixtureMeta, fixtureName, loadFixture } from "./fixture.js";
import { pageTurns } from "./memory-store.js";
import { replayClientInput } from "./replay-client.js";

const AT = "1970-01-01T00:00:00.000Z";

/** A blank session object to decode into. */
export function blankSession(id: string, source: Session["source"], agent: Session["agent"]): Session {
  return { id, agent, source, state: { presence: "live", activity: "unknown", since: AT, fresh: true }, capabilities: {}, created_at: AT, updated_at: AT, last_activity_at: AT };
}

/** An empty snapshot at the start of epoch 1. */
export function emptySnapshot(session: Session): SessionSnapshot {
  return { session, cursor: { epoch: 1, seq: 0 }, turns: [], items: [], interactions: [], inputs: [], has_more_before: false };
}

/**
 * Runs records through a decoder (`runDecoder`, as the bridge runs it, and
 * the timers still due at the end of the log), numbers the events as the
 * bridge does (`pos`, `rev`) and reduces them; returns the snapshot of the
 * whole timeline. Rewinds start over from the turns that are kept.
 */
export function decodeSnapshot(decoder: Decoder, session: Session, records: readonly RawRecord[]): SessionSnapshot {
  const timeline = new Timeline(session, 1, 0, { maxItemText: 64 * 1024, replayMax: 1 << 30, inputRetention: 1 << 30 });
  let draft = new SnapshotDraft(emptySnapshot(session));
  const apply = (events: readonly EventEnvelope["event"][]) => {
    for (const event of events) {
      // Decoder output enters here: parsed once.
      const appended = timeline.append(event, knownEvent(event));
      if (!appended) continue;
      draft.apply(appended.envelope, { known: appended.known });
    }
  };
  // As the bridge runs a decoder (its timers up to each record's time), then the timers still due once the log is over.
  runDecoder(
    decoder,
    records,
    (out) => {
      apply(out.events);
      if (out.rewind) {
        const snapshot = draft.snapshot();
        const to = snapshot.turns.find((t) => t.id === out.rewind!.to);
        if (to) {
          const kept = new Set(snapshot.turns.filter((t) => t.pos < to.pos).map((t) => t.id));
          draft = new SnapshotDraft({
            ...snapshot,
            turns: snapshot.turns.filter((t) => kept.has(t.id)),
            items: snapshot.items.filter((i) => kept.has(i.turn)),
            interactions: snapshot.interactions.filter((i) => kept.has(i.turn)),
          });
        }
      }
    },
    { drain: true },
  );
  return draft.snapshot();
}

/** The items a decoder derives from records. */
export function decodeItems(decoder: Decoder, session: Session, records: readonly RawRecord[]): Item[] {
  return decodeSnapshot(decoder, session, records).items;
}

/** Decoder golden test: `raw.jsonl` through the agent's decoder must produce exactly `expected.items.jsonl`. */
export function runDecoderGolden(agent: AgentDefinition, fixture: Fixture): Outcome {
  if (!fixture.expectedItems) return { kind: "skip", reason: "no expected.items.jsonl" };
  const form = formOfSource(fixture.meta.source);
  const facet = form ? agent.forms[form] : undefined;
  if (!form || !facet) return { kind: "skip", reason: `${agent.name} has no ${fixture.meta.source} form` };
  const items = decodeFixture(agent, fixture);
  // Decoding twice gives the same ids (determinism).
  const again = decodeFixture(agent, fixture);
  const mismatches = compareLists("items", items, fixture.expectedItems);
  if (JSON.stringify(again.map((i) => i.id)) !== JSON.stringify(items.map((i) => i.id))) mismatches.push({ what: "determinism", actual: "a second decoding gave other ids" });
  return outcome(mismatches);
}

/**
 * The items the agent's decoder makes of a fixture's `raw.jsonl`, through the
 * profile of the recorded version — what the golden test compares against
 * and what `tools/fixtures/expected.ts` writes.
 */
export function decodeFixture(agent: AgentDefinition, fixture: Fixture): Item[] {
  const form = formOfSource(fixture.meta.source);
  const facet = form ? agent.forms[form] : undefined;
  if (!form || !facet) throw new Error(`${agent.name} has no ${fixture.meta.source} form`);
  const profile = resolveProfile(agent, { form, agent_version: fixture.meta.agent_version });
  const decoder = facet.decoder({ profile, name: decoderName(agent, form) });
  const session = blankSession(`fixture:${fixtureName(fixture.id)}`, fixture.meta.source, { id: agent.id, version: fixture.meta.agent_version, support: profile.status });
  return decodeItems(decoder, session, fixture.raw);
}

/** The value under `key`, put there first when it is missing. */
function getOrPut<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const known = map.get(key);
  if (known !== undefined) return known;
  const made = make();
  map.set(key, made);
  return made;
}

/** A synchronous in-memory store that answers the engine's reads during a replay. */
class ReplayStore {
  readonly raw = new Map<string, RawRecord[]>();
  readonly events = new Map<string, Map<number, EventEnvelope[]>>();
  readonly term = new Map<string, TermEntry[]>();
  readonly cursors = new Map<string, Record<string, FileCursor>>();
  readonly decoders = new Map<string, { epoch: number; decoder: string }>();
  readonly turns = new Map<string, Map<string, Turn>>();
  readonly items = new Map<string, Map<string, Item>>();
  readonly interactions = new Map<string, Map<string, Interaction>>();

  take(o: BridgeOutput): void {
    const list = <T>(map: Map<string, T[]>, key: string): T[] => getOrPut(map, key, () => []);
    const table = <T>(map: Map<string, Map<string, T>>, key: string): Map<string, T> => getOrPut(map, key, () => new Map());
    switch (o.type) {
      case "store_raw":
        list(this.raw, o.session).push(o.record);
        break;
      case "store_event": {
        const byEpoch = getOrPut(this.events, o.session, () => new Map<number, EventEnvelope[]>());
        getOrPut(byEpoch, o.envelope.epoch, () => []).push(o.envelope);
        break;
      }
      case "store_term":
        list(this.term, o.session).push(o.entry);
        break;
      case "store_cursor":
        this.cursors.set(o.session, { ...this.cursors.get(o.session), [o.path]: o.cursor });
        break;
      case "begin_epoch":
        this.decoders.set(o.session, { epoch: o.epoch, decoder: o.decoder });
        break;
      case "store_turn":
        table(this.turns, `${o.session}\0${o.epoch}`).set(o.turn.id, o.turn);
        break;
      case "store_item":
        table(this.items, `${o.session}\0${o.epoch}`).set(o.item.id, o.item);
        break;
      case "store_interaction":
        table(this.interactions, `${o.session}\0${o.epoch}`).set(o.interaction.id, o.interaction);
        break;
      default:
        break;
    }
  }

  head(session: string): SessionHead {
    const current = this.decoders.get(session);
    const epoch = current?.epoch ?? 0;
    return {
      raw_seq: this.raw.get(session)?.at(-1)?.seq ?? 0,
      epoch,
      event_seq: this.events.get(session)?.get(epoch)?.at(-1)?.seq ?? 0,
      term_seq: this.term.get(session)?.at(-1)?.seq ?? 0,
      cursors: this.cursors.get(session) ?? {},
      ...(current ? { decoder: current.decoder } : {}),
    };
  }

  readTurns(session: string, epoch: number, beforePos: number | undefined, limit: number): TurnPage {
    const key = `${session}\0${epoch}`;
    return pageTurns([...(this.turns.get(key)?.values() ?? [])], [...(this.items.get(key)?.values() ?? [])], [...(this.interactions.get(key)?.values() ?? [])], beforePos, limit);
  }
}

/** Output types that write to the agent: what bridge replays compare byte for byte. */
export const AGENT_WRITES: ReadonlySet<BridgeOutput["type"]> = new Set(["terminal_write", "hook_response", "agent_send"]);

/** A replay's writes to the agent, in the JSON form `expected.writes.jsonl` uses. */
export function agentWrites(outputs: readonly BridgeOutput[]): JsonValue[] {
  return outputs.filter((o) => AGENT_WRITES.has(o.type)).map((o) => BridgeOutputSchema.encode(o) as JsonValue);
}

/** What a bridge replay stored and ended with. */
export interface Replay {
  readonly engine: BridgeEngine;
  readonly outputs: readonly BridgeOutput[];
  /** The session collected: the one named, else the first the replay opened. */
  readonly session?: string;
  readonly raw: readonly RawRecord[];
  readonly events: readonly EventEnvelope[];
  readonly term: readonly TermEntry[];
  /** The whole timeline, from the stored events of the last epoch. */
  readonly state?: SessionSnapshot;
}

/** Reduces stored events (the first one carries the whole session object) to a snapshot. */
export function stateFromEvents(events: readonly EventEnvelope[]): SessionSnapshot | undefined {
  const first = events[0];
  if (!first) return undefined;
  let draft = new SnapshotDraft({ ...emptySnapshot(blankSession(first.session, "terminal", { id: "", support: "untested" })), cursor: { epoch: first.epoch, seq: 0 } });
  for (const envelope of events) {
    if (envelope.epoch !== draft.cursor.epoch) draft = new SnapshotDraft({ ...draft.snapshot(), cursor: { epoch: envelope.epoch, seq: 0 }, turns: [], items: [], interactions: [] });
    draft.apply(envelope);
  }
  return draft.snapshot();
}

/** What a replay's engine is made from: the fixture's `home`, `hook_token` and `config`. */
export interface ReplaySettings {
  readonly home?: string;
  readonly hook_token?: string;
  /** Bridge settings the recording used beyond the defaults (`meta.json` `config`). */
  readonly config?: Partial<BridgeConfig>;
  /** Positions in the inputs before which the product restarted: a new engine on the same store (`meta.json` `restarts`). */
  readonly restarts?: readonly number[];
  /** The session to collect (`meta.json` `session`). Default: the first one opened. */
  readonly session?: string;
}

/** `meta.json`'s `config` without keys whose value is `undefined` (its type allows them; JSON has none), so that it cannot unset a default. */
function definedConfig(config: NonNullable<FixtureMeta["config"]>): Partial<BridgeConfig> {
  return Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)) as Partial<BridgeConfig>;
}

/** The replay settings a fixture's `meta.json` names (the ones that change the engine's outputs). */
export function replaySettingsOf(fixture: Fixture): ReplaySettings {
  const meta = fixture.meta;
  return {
    ...(meta.home === undefined ? {} : { home: meta.home }),
    ...(meta.hook_token === undefined ? {} : { hook_token: meta.hook_token }),
    ...(meta.config === undefined ? {} : { config: definedConfig(meta.config) }),
    ...(meta.restarts === undefined ? {} : { restarts: meta.restarts }),
    ...(meta.session === undefined ? {} : { session: meta.session }),
  };
}

/**
 * The engine options of a replay. A recorder builds its engine with the same
 * options, so that replaying what it recorded gives the same outputs: session
 * ids the engine makes are `00000000-0000-7000-8000-<n>`, numbered from 1.
 * Without `config`, replays see file changes only as recorded and do not
 * poll files of their own.
 */
export function replayEngineOptions(agent: AgentDefinition, settings: ReplaySettings = {}): BridgeOptions {
  let ids = 0;
  return {
    server: { name: "conformance" },
    transcript_poll_ms: 0,
    ...settings.config,
    hook_token: settings.hook_token ?? "fixture-token",
    home: settings.home ?? "/path/to/user",
    adapters: [agent],
    ids: { session: () => `00000000-0000-7000-8000-${String(++ids).padStart(12, "0")}` },
  };
}

/**
 * Feeds recorded inputs into a fresh {@link BridgeEngine} with one agent and
 * collects what the first session stored. Store reads the recording does
 * not answer are answered from what the replay stored so far.
 */
export function replayBridge(agent: AgentDefinition, inputs: readonly BridgeInput[], options: ReplaySettings = {}): Replay {
  let engine = new BridgeEngine(replayEngineOptions(agent, options));
  const outputs: BridgeOutput[] = [];
  const store = new ReplayStore();
  const listings = new Map<string, string[]>();
  const reopened = new Set<string>();
  type Read = Extract<BridgeOutput, { type: "read_raw" | "read_events" | "read_turns" }>;
  const pendingReads = new Map<string, Read>();
  const fromStore = (o: Read): BridgeInput => {
    if (o.type === "read_raw") return { type: "raw_read", session: o.session, request: o.request, records: (store.raw.get(o.session) ?? []).filter((r) => r.seq >= o.from && r.seq <= o.to) };
    if (o.type === "read_events")
      return { type: "events_read", session: o.session, request: o.request, events: (store.events.get(o.session)?.get(o.epoch) ?? []).filter((e) => e.seq >= o.from && e.seq <= o.to) };
    return { type: "turns_read", session: o.session, request: o.request, page: store.readTurns(o.session, o.epoch, o.before_pos, o.limit) };
  };
  const answered = new Set(
    inputs.flatMap((i) =>
      i.type === "session_loaded"
        ? [`load\0${i.session}`]
        : i.type === "raw_read" || i.type === "events_read" || i.type === "turns_read" || i.type === "history_read_failed"
          ? [`${i.session}\0${i.request}`]
          : [],
    ),
  );
  const take = (batch: readonly BridgeOutput[]) => {
    for (const o of batch) {
      outputs.push(o);
      store.take(o);
      if (o.type === "list_dir") getOrPut(listings, o.path, () => []).push(o.request);
      if (o.type === "load_session" && !answered.has(`load\0${o.session}`)) take(engine.sessionLoaded(o.session, store.head(o.session)));
      if (o.type === "read_raw" || o.type === "read_events" || o.type === "read_turns") {
        const key = `${o.session}\0${o.request}`;
        if (!answered.has(key)) take(engine.handle(fromStore(o)));
        // Turn positions are event numbers. A replay can number more events than the recording did.
        else if (reopened.has(o.session) || (o.type === "read_turns" && store.decoders.get(o.session)?.epoch === o.epoch)) pendingReads.set(key, o);
      }
    }
  };
  const restarts = new Set(options.restarts ?? []);
  for (const [i, input] of inputs.entries()) {
    // The product restarted: a new engine, the same store.
    if (restarts.has(i)) {
      engine = new BridgeEngine(replayEngineOptions(agent, options));
      listings.clear();
      pendingReads.clear();
      for (const session of store.decoders.keys()) reopened.add(session);
    }
    // A recorded restart reopens this replay's data, including the decoder version that actually wrote it.
    if (input.type === "session_loaded" && reopened.has(input.session)) {
      const head = store.head(input.session);
      if (head.decoder !== input.head.decoder) {
        take(engine.handle({ ...input, head }));
        continue;
      }
      reopened.delete(input.session);
    }
    if (input.type === "raw_read" || input.type === "events_read" || input.type === "turns_read") {
      const key = `${input.session}\0${input.request}`;
      const read = pendingReads.get(key);
      if (read) {
        pendingReads.delete(key);
        take(engine.handle(fromStore(read)));
        continue;
      }
    }
    // Directory results were captured by path. Additional store reads can shift their request ids during replay.
    if (input.type === "dir_listed" || input.type === "dir_list_failed") {
      const requests = listings.get(input.path);
      if (requests?.length) {
        const index = requests.indexOf(input.request);
        const [request] = requests.splice(Math.max(0, index), 1);
        take(engine.handle({ ...input, request: request! }));
        continue;
      }
    }
    take(engine.handle(input.type === "client_bytes" ? replayClientInput(input, outputs) : input));
  }
  const session = options.session ?? outputs.find((o) => o.type === "load_session")?.session;
  const mine = <T extends BridgeOutput["type"]>(type: T) => outputs.filter((o): o is Extract<BridgeOutput, { type: T }> => o.type === type && "session" in o && o.session === session);
  const events = mine("store_event").map((o) => o.envelope);
  const lastEpoch = events.at(-1)?.epoch;
  const state = stateFromEvents(events.filter((e) => e.epoch === lastEpoch));
  return {
    engine,
    outputs,
    ...(session === undefined ? {} : { session }),
    raw: mine("store_raw").map((o) => o.record),
    events,
    term: mine("store_term").map((o) => o.entry),
    ...(state ? { state } : {}),
  };
}

/**
 * Bridge replay test: `bridge.jsonl` (inputs a product recorded) through a
 * {@link BridgeEngine} must store exactly `raw.jsonl`, end with the timeline
 * in `expected.state.json` when present, write to the agent exactly what
 * `expected.writes.jsonl` says when present (terminal bytes, hook replies,
 * agent messages), and log a terminal plane that exports to `term.cast`
 * when present.
 */
export function runBridgeReplay(agent: AgentDefinition, fixture: Fixture): Outcome {
  if (!fixture.bridge) return { kind: "skip", reason: "no bridge.jsonl" };
  const replay = replayBridge(agent, fixture.bridge, replaySettingsOf(fixture));
  if (replay.session === undefined) return outcome([{ what: "session", expected: "a session", actual: "none was opened" }]);
  const mismatches: Mismatch[] = [...compareLists("raw.jsonl", replay.raw, fixture.raw)];
  if (fixture.expectedState !== undefined) mismatches.push(...compareLists("expected.state.json", [replay.state ?? null], [fixture.expectedState]));
  if (fixture.expectedWrites !== undefined) mismatches.push(...compareLists("expected.writes.jsonl", agentWrites(replay.outputs), fixture.expectedWrites));
  if (fixture.cast) {
    const first = replay.term.find((e) => e.kind === "resize");
    const size = first?.kind === "resize" ? first : { cols: fixture.cast.header.width, rows: fixture.cast.header.height };
    const exported = parseCast(exportCast(replay.term, { cols: size.cols, rows: size.rows }));
    if (!exported.ok) mismatches.push({ what: "term.cast", actual: exported.error });
    else mismatches.push(...compareLists("term.cast", exported.value.events, fixture.cast.events));
  }
  return outcome(mismatches);
}

/** Results for one fixture. */
export interface FixtureReport {
  readonly id: FixtureId;
  readonly decoder: Outcome;
  readonly bridge: Outcome;
}

/**
 * Loads every fixture under `root` and runs both tests with the agent whose
 * id matches the fixture's directory. Fixtures without a matching agent are
 * reported as skipped; a fixture that does not load is an error.
 */
export function runFixtures(fs: FixtureFs, root: string, agents: readonly AgentDefinition[]): FixtureReport[] {
  return discoverFixtures(fs, root).map((dir) => {
    const loaded = loadFixture(fs, dir);
    const parts = dir.split("/").filter(Boolean);
    const id: FixtureId = loaded.ok ? loaded.value.id : { agent: parts.at(-3) ?? "", version: parts.at(-2) ?? "", scenario: parts.at(-1) ?? "" };
    if (!loaded.ok) {
      const broken: Outcome = { kind: "fail", mismatches: [{ what: "load", actual: loaded.error }] };
      return { id, decoder: broken, bridge: broken };
    }
    const agent = agents.find((a) => a.id === id.agent);
    if (!agent) {
      const skipped: Outcome = { kind: "skip", reason: `no adapter for ${id.agent}` };
      return { id, decoder: skipped, bridge: skipped };
    }
    return { id, decoder: runDecoderGolden(agent, loaded.value), bridge: runBridgeReplay(agent, loaded.value) };
  });
}
