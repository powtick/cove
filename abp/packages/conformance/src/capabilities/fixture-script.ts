/**
 * Helpers for an {@link AgentScript} driven by recorded fixtures: a real
 * agent's script plays slices of what was recorded (hooks, record file
 * lines, OSC 7501 reports, screens) into a {@link World}, with the native
 * ids and texts of the recording replaced by the ones the case asks for.
 *
 * Scripts live with their adapter (`adapters/<agent>/test/script.ts`) and
 * import only types from this package; the repository test loads the
 * agent's fixtures and hands them over as a {@link ScriptKit}.
 */
import { type JsonValue, type RawRecord, rawDataBytes, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { encodePaste, type ScreenSnapshot } from "@agent-bridge/term";

import type { Fixture } from "../fixture.js";
import type { World } from "../world.js";
import { lastPrompt } from "./echo-script.js";

/** A text replacement applied to a record before it is played. */
export type Rewrite = (text: string) => string;

/** What a fixture-driven script gets. */
export interface ScriptKit {
  /** The agent version the fixtures were recorded with. */
  readonly version: string;
  /** Fixtures by scenario name. */
  readonly fixtures: ReadonlyMap<string, Fixture>;
  /** The terminal size shared by bridge recordings. Unavailable for decoder excerpts alone. */
  readonly size: { readonly cols: number; readonly rows: number };
  /** The raw records of a scenario (throws when it was not recorded). */
  raw(scenario: string): readonly RawRecord[];
  /** The record's data as text. */
  text(record: RawRecord): string;
  /** The record's data parsed as JSON (or undefined). */
  json(record: RawRecord): JsonValue | undefined;
  /**
   * Plays records into a session of the world, in order: hooks are posted
   * (with the session's header unless `external`), record file lines are
   * appended to their file (the path rewritten too), OSC 7501 reports are
   * written as terminal output, and `screen` records become screen
   * snapshots. Other channels are skipped.
   */
  play(world: World, session: string, records: readonly RawRecord[], options?: { readonly rewrite?: Rewrite; readonly external?: boolean }): Promise<void>;
  /** A rewrite that replaces every occurrence of each key by its value (JSON string escaping applied to the values). */
  replace(pairs: Readonly<Record<string, string>>): Rewrite;
  /**
   * A rewrite that gives every UUID in the text a new one, the same within
   * one rewrite and different from any other rewrite's, except those in
   * `keep` (playing one recorded slice twice must not repeat its ids).
   */
  fresh(keep?: Iterable<string>): Rewrite;
  /** Rewrites applied one after the other. */
  chain(...rewrites: Rewrite[]): Rewrite;
  /** The last input the bridge typed into a session (including newlines inside a paste), without bracketed-paste marks. */
  lastTyped(world: World, session: string): string;
  /** Session ids the bridge announced so far in a world. */
  opened(world: World): string[];
  /** Interaction ids the bridge opened so far in a world. */
  interactions(world: World): string[];
  /** The hook records of a scenario with the given event label. */
  hooks(scenario: string, event: string): RawRecord[];
  /** The first OSC 7501 report of a scenario in the given state. */
  osc(scenario: string, state: string): RawRecord[];
  /** The `local-typing` draft screen, with `text` as the leftover input. */
  inputBox(world: World, session: string, text: string): Promise<void>;
  /** The trust dialog screen of `startup-dialog`, if recorded. */
  trustScreen(): ScreenSnapshot | undefined;
  /** A player for one agent's recordings: the state, identity, play, external and history machinery its script shares. */
  player<S extends PlayerState>(options: PlayerOptions<S>): ScenarioPlayer<S>;
}

/** What a player tracks per session: the agent's native id and record file. */
export interface PlayerState {
  readonly native: string;
  readonly path: string;
}

interface RecordedControl {
  command: string;
  steps: number;
  /** Additional repaints before the final key takes effect. */
  trailingScreens?: number;
}

/** One agent's way of playing its recordings into a world. */
export interface PlayerOptions<S extends PlayerState> {
  /** The record file of a native id. */
  nativePath(native: string): string;
  /** The hook payload fields that name the native id and the record file. */
  readonly fields: { readonly native: string; readonly path: string };
  /** The rest of a new session's state (beyond `native` and `path`). */
  init?(): Omit<S, "native" | "path">;
  /** The agent's own numbering applied to each played record, after the base rewrite (uids fresh, identity replaced). */
  rewrite?(state: S, text: string): string;
  /** The state of a session adopted from an external recording (default: the same state). */
  adopt?(state: S): S;
  /** The scenario whose first hook names the native session. Default `prompt-and-answer`. */
  readonly identityFrom?: string;
  /** The menu command and the number of writes to play from the recorded terminal. */
  readonly controls?: Readonly<Record<string, RecordedControl>>;
  /** The original text of the message queued directly for a child, if recorded. */
  backgroundMessage?(scenario: string): string | undefined;
}

export interface ScenarioPlayer<S extends PlayerState> {
  /** The state of a session, created on first use. */
  state(world: World, session: string): S;
  /** The native id and record file of a scenario (from its first hook). */
  identity(scenario: string): { readonly native: string; readonly path: string };
  /** Plays a slice: identity and record file rewritten, uuids fresh, the agent's own numbering applied. */
  play(world: World, session: string, scenario: string, records: readonly RawRecord[], pairs?: Readonly<Record<string, string>>, options?: { readonly external?: boolean }): Promise<void>;
  /** In a fresh session play either side of a recorded boundary, preserving ids across the two slices. */
  background(world: World, session: string, scenario: string, phase: "start" | "finish", text?: string, through?: RawRecord): Promise<void>;
  /** Opens an external session from `external-session` and returns the session the bridge opened. */
  external(world: World): Promise<string>;
  /** Writes a scenario's records as the session's history file; returns the path. */
  history(world: World, native: string, pairs?: Readonly<Record<string, string>>): Promise<string>;
}

/** JSON string content (without quotes) for `text`. */
export function jsonEscape(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Makes the kit for one agent's fixtures. */
export function scriptKit(agent: string, version: string, fixtures: readonly Fixture[]): ScriptKit {
  const byName = new Map(fixtures.map((f) => [f.id.scenario, f]));
  let freshness = 0;
  // The same records are read over and over by the cases: decode and parse each once.
  const texts = new WeakMap<RawRecord, string>();
  const textsOf = (record: RawRecord): string => {
    let text = texts.get(record);
    if (text === undefined) {
      text = utf8Decode(rawDataBytes(record.data));
      texts.set(record, text);
    }
    return text;
  };
  const recordings = fixtures.filter((f) => f.bridge !== undefined);
  const sizes = new Set(recordings.map((f) => `${f.meta.cols ?? "?"}x${f.meta.rows ?? "?"}`));
  const { cols, rows } = recordings[0]?.meta ?? {};
  const size = cols === undefined || rows === undefined ? undefined : { cols, rows };
  if (recordings.length && (!size || sizes.size !== 1)) throw new Error(`${agent} ${version}: bridge recordings must declare one terminal size in meta.json (cols, rows): ${[...sizes].join(", ")}`);
  const raw = (scenario: string): readonly RawRecord[] => {
    const f = byName.get(scenario);
    if (!f) throw new Error(`${agent} ${version}: no recorded scenario ${scenario}`);
    return f.raw;
  };
  const hooks = (scenario: string, event: string) => raw(scenario).filter((r) => r.channel === "hook" && r.label === event);
  const osc = (scenario: string, state: string) =>
    raw(scenario)
      .filter((r) => r.channel === "osc" && r.label === state)
      .slice(0, 1);
  const json = (record: RawRecord): JsonValue | undefined => {
    try {
      return JSON.parse(textsOf(record)) as JsonValue;
    } catch {
      return undefined;
    }
  };
  const kit: ScriptKit = {
    version,
    fixtures: byName,
    get size() {
      if (!size) throw new Error(`${agent} ${version}: no bridge recording supplies a terminal size`);
      return size;
    },
    raw,
    text: textsOf,
    json,
    replace(pairs) {
      const entries = Object.entries(pairs).sort((a, b) => b[0].length - a[0].length);
      return (t) => entries.reduce((acc, [from, to]) => (from === "" ? acc : acc.split(from).join(jsonEscape(to))), t);
    },
    fresh(keep = []) {
      const kept = new Set(keep);
      const salt = ++freshness;
      const map = new Map<string, string>();
      return (t) =>
        t.replace(UUID, (u) => {
          if (kept.has(u)) return u;
          let v = map.get(u);
          if (!v) {
            v = `00000000-0000-4000-8${String(salt % 1000).padStart(3, "0")}-${String(map.size + 1).padStart(12, "0")}`;
            map.set(u, v);
          }
          return v;
        });
    },
    chain:
      (...rewrites) =>
      (t) =>
        rewrites.reduce((acc, r) => r(acc), t),
    lastTyped: lastPrompt,
    opened: (world) => world.notices.flatMap((n) => (n.kind === "session_opened" ? [n.session.id] : [])),
    interactions: (world) => world.notices.flatMap((n) => (n.kind === "event" && n.event.type === "interaction_opened" ? [(n.event as { interaction: { id: string } }).interaction.id] : [])),
    hooks,
    osc,
    async inputBox(world, session, draftText) {
      const draft = byName.get("local-typing")?.screens.find((s) => s.name.includes("draft"));
      if (!draft) throw new Error(`${agent} ${version}: no recorded draft screen`);
      await world.screen(session, { ...draft.screen, lines: draft.screen.lines.map((l) => l.replace("draft text that stays", draftText)) });
    },
    trustScreen: () => byName.get("startup-dialog")?.screens.find((s) => s.name.includes("trust"))?.screen,
    player: (options) => scenarioPlayer(kit, agent, options),
    async play(world, session, records, options = {}) {
      const rewrite = options.rewrite ?? ((t: string) => t);
      for (const record of records) {
        const body = rewrite(textsOf(record));
        switch (record.channel) {
          case "hook": {
            let payload: object;
            try {
              payload = JSON.parse(body) as object;
            } catch {
              continue;
            }
            await world.hook(agent, payload, options.external ? undefined : session);
            break;
          }
          case "transcript": {
            if (!record.file || record.label === "file_reset" || record.label === "imported" || record.label === "record_dropped") continue;
            await world.append(rewrite(record.file.path), body);
            break;
          }
          case "osc":
            await world.output(session, `\x1b]7501;${body}\x07`);
            break;
          case "screen": {
            try {
              const state = JSON.parse(body) as { screen?: ScreenSnapshot };
              if (state.screen) await world.screen(session, state.screen);
            } catch {
              // not a screen state
            }
            break;
          }
          default:
            break;
        }
      }
    },
  };
  return kit;
}

/** A player: the machinery every fixture-driven script shares, with the agent's own bits as options. */
function scenarioPlayer<S extends PlayerState>(kit: ScriptKit, agent: string, options: PlayerOptions<S>): ScenarioPlayer<S> {
  // By the world's machine: what the agent keeps outlives a restart of the product.
  const states = new WeakMap<object, Map<string, S>>();
  let natives = 0;
  const identityFrom = options.identityFrom ?? "prompt-and-answer";

  const identity = (scenario: string) => {
    for (const r of kit.raw(scenario)) {
      if (r.channel !== "hook") continue;
      const p = kit.json(r) as Record<string, unknown> | undefined;
      const native = p?.[options.fields.native];
      const path = p?.[options.fields.path];
      if (typeof native === "string" && typeof path === "string") return { native, path };
    }
    throw new Error(`${agent}: ${scenario}: no hook names the session`);
  };
  const state = (world: World, session: string): S => {
    let map = states.get(world.machine);
    if (!map) {
      map = new Map();
      states.set(world.machine, map);
    }
    let s = map.get(session);
    if (!s) {
      const native = `00000000-0000-4000-8000-${String(++natives).padStart(12, "0")}`;
      s = { ...(options.init?.() ?? ({} as Omit<S, "native" | "path">)), native, path: options.nativePath(native) } as S;
      map.set(session, s);
    }
    return s;
  };
  const play = async (
    world: World,
    session: string,
    scenario: string,
    records: readonly RawRecord[],
    pairs: Readonly<Record<string, string>> = {},
    playOptions: { readonly external?: boolean } = {},
  ) => {
    const s = state(world, session);
    const from = identity(scenario);
    const base = kit.chain(kit.replace({ [from.path]: s.path, [from.native]: s.native, ...pairs }), kit.fresh([s.native]));
    const rewrite = options.rewrite ? (t: string) => options.rewrite!(s, base(t)) : base;
    await kit.play(world, session, records, { rewrite, ...(playOptions.external ? { external: true } : {}) });
  };
  return {
    state,
    identity,
    play,
    async background(world, session, scenario, phase, text, through = kit.hooks(scenario, "Stop")[0]) {
      const records = kit.raw(scenario);
      const cut = through ? records.indexOf(through) + 1 : 0;
      if (!cut || cut === records.length) throw new Error(`${agent}: ${scenario}: missing background recording boundary`);
      const from = identity(scenario);
      const s = state(world, session);
      // Each case uses the entire recording once. Fresh ids per slice would
      // disconnect completions from launches and children from their parents.
      const pairs: Record<string, string> = { [from.path]: s.path, [from.native]: s.native };
      let replacement: { from: string; to: string } | undefined;
      if (phase === "finish" && text !== undefined) {
        const recorded = options.backgroundMessage?.(scenario);
        if (!recorded) throw new Error(`${agent}: ${scenario}: missing recorded child message`);
        pairs[jsonEscape(recorded)] = text;
        replacement = { from: recorded, to: text };
      }
      const control = options.controls?.[scenario];
      if (control && phase === "finish") await driveRecordedInput(world, session, kit.fixtures.get(scenario)!, phase, control, replacement);
      const rewrite = kit.replace(pairs);
      await kit.play(world, session, phase === "start" ? records.slice(0, cut) : records.slice(cut), { rewrite });
      if (control && phase === "start") await driveRecordedInput(world, session, kit.fixtures.get(scenario)!, phase, control);
      await world.settle();
    },
    async external(world) {
      const before = new Set(kit.opened(world));
      const placeholder = `external-${world.notices.length}`;
      await play(world, placeholder, "external-session", kit.hooks("external-session", "SessionStart"), {}, { external: true });
      const session = kit.opened(world).find((x) => !before.has(x))!;
      const map = states.get(world.machine)!;
      map.set(session, options.adopt ? options.adopt(map.get(placeholder)!) : map.get(placeholder)!);
      return session;
    },
    async history(world, native, pairs = {}) {
      const from = identity(identityFrom);
      const path = options.nativePath(native);
      const rewrite = kit.chain(kit.replace({ [from.path]: path, [from.native]: native, ...pairs }), kit.fresh([native]));
      const body = kit
        .raw(identityFrom)
        .filter((r) => r.channel === "transcript")
        .map((r) => `${rewrite(kit.text(r))}\n`)
        .join("");
      world.files.set(path, utf8Encode(body));
      return path;
    },
  };
}

/** The picker starts at the prompt just before the recorded command.
 * Compare each write before releasing its next recorded screen. */
async function driveRecordedInput(world: World, session: string, fixture: Fixture, phase: "start" | "finish", control: RecordedControl, replacement?: { from: string; to: string }): Promise<void> {
  const { command, steps, trailingScreens = 0 } = control;
  const frames = fixture.bridge?.flatMap((b) => (b.type === "screen" ? [b.snapshot] : [])) ?? [];
  const first = frames.findIndex((s) => s.lines.some((l) => l.trim().split(/\s+/)[1] === command));
  if (first < 1 || !frames[first + steps + trailingScreens - 1]) throw new Error(`${fixture.dir}: missing input screens for ${command}`);
  if (phase === "start") return world.screen(session, frames[first - 1]!);
  const actions = (fixture.inputs as { actions: { text?: string; keys?: string[] }[] }).actions;
  const index = actions.findIndex((a) => a.text === command);
  if (index < 0) throw new Error(`${fixture.dir}: no recorded ${command}`);
  const rewrite = (line: string) => (replacement ? line.replace(replacement.from, () => replacement.to) : line);
  let expected = "";
  const checkWrites = (step: number) => {
    const typed = world.typed(session).replace(/\x1b\[20[01]~/g, "");
    if (typed !== expected) throw new Error(`${fixture.dir}: unexpected terminal writes at step ${step}`);
  };
  for (let i = 0; i < steps; i++) {
    const action = actions[index + i]!;
    const text = rewrite(action.text ?? action.keys!.map((k) => (k === "enter" ? "\r" : k === "escape" ? "\x1b" : k)).join(""));
    expected += utf8Decode(encodePaste(text, false));
    checkWrites(i + 1);
    const frame = frames[first + i]!;
    await world.screen(session, { ...frame, lines: frame.lines.map(rewrite) });
  }
  for (const frame of frames.slice(first + steps, first + steps + trailingScreens)) {
    checkWrites(steps + 1);
    await world.screen(session, { ...frame, lines: frame.lines.map(rewrite) });
  }
  checkWrites(steps + 1);
}
