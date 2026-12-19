import { BridgeConfigSchema, type BridgeInput, BridgeInputSchema } from "@agent-bridge/bridge";
import { err, type JsonValue, ok, parseJson, type RawRecord, type Result, SessionSourceSchema } from "@agent-bridge/protocol";
import { AppendCheck, type CastEvent, type CastHeader, JsonlDecoder, parseCast, parseRawRecord } from "@agent-bridge/raw";
import { type ScreenSnapshot, ScreenSnapshotSchema } from "@agent-bridge/term";
import * as z from "zod";

/**
 * Read access to a fixture tree, supplied by the caller (a test passes a
 * few lines over `node:fs`). The package itself performs no I/O.
 */
export interface FixtureFs {
  /** Entries of a directory, or `undefined` if it does not exist. */
  list(dir: string): readonly { readonly name: string; readonly dir: boolean }[] | undefined;
  /** A file's text, or `undefined` if it does not exist. */
  read(path: string): string | undefined;
}

/** File names inside a scenario directory. */
export const LAYOUT = {
  /** Scenario metadata (required). */
  META: "meta.json",
  /** Raw records, one per line (required). */
  RAW: "raw.jsonl",
  /** The terminal plane as asciicast v2. */
  CAST: "term.cast",
  /** Directory of screen snapshots (`*.json`). */
  SCREENS: "screens",
  /** Input script for input-strategy tests. */
  INPUTS: "inputs.json",
  /** Bridge inputs as recorded by a product, one per line. */
  BRIDGE: "bridge.jsonl",
  /** Items the decoder must produce, one per line. */
  EXPECTED_ITEMS: "expected.items.jsonl",
  /** Final session snapshot after replaying `bridge.jsonl`. */
  EXPECTED_STATE: "expected.state.json",
  /** What replaying `bridge.jsonl` writes to the agent (terminal writes, hook replies, agent messages), one per line. */
  EXPECTED_WRITES: "expected.writes.jsonl",
} as const;

export const FixtureMetaSchema = z
  .object({
    agent: z.string().describe("Agent id; must match the directory name."),
    agent_version: z.string().describe("Agent version; must match the directory name."),
    source: SessionSourceSchema,
    cols: z.int().positive().optional().describe("Columns of the terminal the scenario was recorded in."),
    rows: z.int().positive().optional().describe("Rows of the terminal the scenario was recorded in."),
    description: z.string().optional().describe("What the scenario exercises."),
    home: z.string().optional().describe("Home directory the recording used. Default `/path/to/user`."),
    hook_token: z.string().optional().describe("Hook token the recording used. Default `fixture-token`."),
    config: BridgeConfigSchema.partial()
      .optional()
      .describe("Bridge settings the recording used beyond the replay defaults (for example `lifecycle`, `import`, `transcript_poll_ms`); a replay uses the same."),
    session: z.string().optional().describe("The session whose raw records and terminal plane the fixture holds. Default: the first one the replay opens."),
    restarts: z.array(z.int().nonnegative()).optional().describe("Positions in `bridge.jsonl` (0-based) before which the product restarted: the replay goes on with a new engine on the same store."),
  })
  .describe("Contents of a fixture's `meta.json`.");
export type FixtureMeta = z.infer<typeof FixtureMetaSchema>;

/** `<agent>/<version>/<scenario>`. */
export interface FixtureId {
  readonly agent: string;
  readonly version: string;
  readonly scenario: string;
}

export function fixtureName(id: FixtureId): string {
  return `${id.agent}/${id.version}/${id.scenario}`;
}

/** A loaded fixture. */
export interface Fixture {
  readonly id: FixtureId;
  readonly dir: string;
  readonly meta: FixtureMeta;
  readonly raw: readonly RawRecord[];
  readonly expectedItems?: readonly JsonValue[];
  readonly expectedState?: JsonValue;
  /** `expected.writes.jsonl`, in the JSON form of {@link BridgeOutput}. */
  readonly expectedWrites?: readonly JsonValue[];
  readonly inputs?: JsonValue;
  readonly bridge?: readonly BridgeInput[];
  readonly cast?: { readonly header: CastHeader; readonly events: readonly CastEvent[] };
  readonly screens: readonly { readonly name: string; readonly screen: ScreenSnapshot }[];
}

const join = (...parts: string[]) =>
  parts
    .filter((part) => part.length > 0)
    .join("/")
    .replace(/\/+/g, "/");
const pathParts = (path: string) => path.split(/[\\/]+/).filter(Boolean);
const base = (path: string) => pathParts(path).at(-1) ?? "";

function subdirs(fs: FixtureFs, dir: string): string[] {
  return (fs.list(dir) ?? [])
    .filter((e) => e.dir && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
}

/** Every `<agent>/<version>/<scenario>` directory under `root`; files at any level are skipped. */
export function discoverFixtures(fs: FixtureFs, root: string): string[] {
  const out: string[] = [];
  for (const agent of subdirs(fs, root)) {
    for (const version of subdirs(fs, join(root, agent))) {
      for (const scenario of subdirs(fs, join(root, agent, version))) out.push(join(root, agent, version, scenario));
    }
  }
  return out;
}

function lines<T>(path: string, text: string, parse: (v: unknown) => Result<T, string>): Result<T[], string> {
  const decoder = new JsonlDecoder(parse);
  const out: T[] = [];
  const results = [...decoder.push(text)];
  const last = decoder.finish();
  if (last) results.push(last);
  for (const r of results) {
    if (!r.ok) return err(`${path}: line ${r.error.kind === "json" ? r.error.line : "?"}: ${r.error.kind === "json" ? r.error.message : "out of order"}`);
    out.push(r.value);
  }
  return ok(out);
}

function json(path: string, text: string): Result<JsonValue, string> {
  const parsed = parseJson(text);
  return parsed.ok ? ok(parsed.value as JsonValue) : err(`${path}: ${parsed.error}`);
}

/** Loads the scenario directory `dir`. */
export function loadFixture(fs: FixtureFs, dir: string): Result<Fixture, string> {
  const parts = pathParts(dir);
  const id: FixtureId = { agent: parts.at(-3) ?? "", version: parts.at(-2) ?? "", scenario: parts.at(-1) ?? "" };

  const metaPath = join(dir, LAYOUT.META);
  const metaText = fs.read(metaPath);
  if (metaText === undefined) return err(`${metaPath}: missing`);
  const metaJson = json(metaPath, metaText);
  if (!metaJson.ok) return metaJson;
  const meta = FixtureMetaSchema.safeParse(metaJson.value);
  if (!meta.success) return err(`${metaPath}: ${meta.error.message}`);
  if (meta.data.agent !== id.agent || meta.data.agent_version !== id.version) {
    return err(`${metaPath}: meta says ${meta.data.agent}/${meta.data.agent_version}, directory says ${id.agent}/${id.version}`);
  }

  const rawPath = join(dir, LAYOUT.RAW);
  const rawText = fs.read(rawPath);
  if (rawText === undefined) return err(`${rawPath}: missing`);
  const raw = lines(rawPath, rawText, parseRawRecord);
  if (!raw.ok) return raw;
  const check = new AppendCheck();
  for (const record of raw.value) {
    const accepted = check.accept(record);
    if (!accepted.ok) return err(`${rawPath}: seq ${record.seq} does not increase`);
  }

  const fixture: {
    -readonly [K in keyof Fixture]: Fixture[K];
  } = { id, dir, meta: meta.data, raw: raw.value, screens: [] };

  const itemsPath = join(dir, LAYOUT.EXPECTED_ITEMS);
  const itemsText = fs.read(itemsPath);
  if (itemsText !== undefined) {
    const items = lines(itemsPath, itemsText, (v) => ok(v as JsonValue));
    if (!items.ok) return items;
    fixture.expectedItems = items.value;
  }
  const writesPath = join(dir, LAYOUT.EXPECTED_WRITES);
  const writesText = fs.read(writesPath);
  if (writesText !== undefined) {
    const writes = lines(writesPath, writesText, (v) => ok(v as JsonValue));
    if (!writes.ok) return writes;
    fixture.expectedWrites = writes.value;
  }
  for (const [name, key] of [
    [LAYOUT.EXPECTED_STATE, "expectedState"],
    [LAYOUT.INPUTS, "inputs"],
  ] as const) {
    const path = join(dir, name);
    const text = fs.read(path);
    if (text === undefined) continue;
    const value = json(path, text);
    if (!value.ok) return value;
    fixture[key] = value.value;
  }
  const bridgePath = join(dir, LAYOUT.BRIDGE);
  const bridgeText = fs.read(bridgePath);
  if (bridgeText !== undefined) {
    const inputs = lines(bridgePath, bridgeText, (v) => {
      const parsed = BridgeInputSchema.safeParse(v);
      return parsed.success ? ok(parsed.data) : err(parsed.error.message);
    });
    if (!inputs.ok) return inputs;
    fixture.bridge = inputs.value;
  }
  const castPath = join(dir, LAYOUT.CAST);
  const castText = fs.read(castPath);
  if (castText !== undefined) {
    const cast = parseCast(castText);
    if (!cast.ok) return err(`${castPath}: ${JSON.stringify(cast.error)}`);
    fixture.cast = cast.value;
  }
  const screensDir = join(dir, LAYOUT.SCREENS);
  const screens: { name: string; screen: ScreenSnapshot }[] = [];
  for (const entry of [...(fs.list(screensDir) ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.dir || !entry.name.endsWith(".json")) continue;
    const path = join(screensDir, entry.name);
    const value = json(path, fs.read(path) ?? "");
    if (!value.ok) return value;
    const screen = ScreenSnapshotSchema.safeParse(value.value);
    if (!screen.success) return err(`${path}: ${screen.error.message}`);
    screens.push({ name: base(path), screen: screen.data });
  }
  fixture.screens = screens;
  return ok(fixture);
}
