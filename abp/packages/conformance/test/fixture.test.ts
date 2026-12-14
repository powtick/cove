import { describe, expect, test } from "bun:test";
import echo, { DECODER_VERSION } from "@agent-bridge/adapter-echo";

import { discoverFixtures, type FixtureFs, loadFixture, runDecoderGolden, runFixtures } from "../src/index.js";

/** A fixture tree in memory: path → file text. */
function memoryFs(files: Record<string, string>): FixtureFs {
  return {
    list(dir) {
      const prefix = `${dir}/`;
      const names = new Map<string, boolean>();
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue;
        const [name, ...rest] = path.slice(prefix.length).split("/");
        names.set(name!, rest.length > 0 || names.get(name!) === true);
      }
      return names.size === 0 ? undefined : [...names].map(([name, dir]) => ({ name, dir }));
    },
    read: (path) => files[path],
  };
}

const meta = (agent = "echo", version = "1.0.0") => JSON.stringify({ agent, agent_version: version, source: "terminal" });
const say = (seq: number, text: string) => JSON.stringify({ seq, channel: "transcript", data: { text: JSON.stringify({ type: "agent", id: `m${seq}`, text }) } });
/** Echo puts agent text without a turn into a turn of its own; the turn and its state take seq 1 and 2. */
const item = (seq: number, text: string, pos: number) =>
  JSON.stringify({
    id: `m${seq}`,
    turn: "t1",
    pos,
    rev: 1,
    actor: { kind: "agent" },
    created_at: "1970-01-01T00:00:00.000Z",
    final: true,
    fallback: text,
    body: { type: "agent_message", text },
    source: { decoder: "echo/terminal", decoder_version: DECODER_VERSION, channel: "transcript", records: [seq] },
  });

const tree = {
  "/f/echo/1.0.0/hello/meta.json": meta(),
  "/f/echo/1.0.0/hello/raw.jsonl": `${say(1, "hello")}\n${say(3, "world")}\n`,
  "/f/echo/1.0.0/hello/expected.items.jsonl": `${item(1, "hello", 3)}\n${item(3, "world", 4)}\n`,
  "/f/echo/1.0.0/hello/screens/001.json": JSON.stringify({ cols: 20, rows: 2, lines: ["hello", "world"] }),
  "/f/echo/1.0.0/hello/term.cast": '{"version":2,"width":20,"height":2}\n[0.1,"o","hello\\r\\n"]\n',
  "/f/README.md": "not a fixture",
};

describe("fixtures", () => {
  test("discovers and loads the layout", () => {
    const fs = memoryFs(tree);
    const dirs = discoverFixtures(fs, "/f");
    expect(dirs).toEqual(["/f/echo/1.0.0/hello"]);
    const loaded = loadFixture(fs, dirs[0]!);
    if (!loaded.ok) throw new Error(loaded.error);
    expect(loaded.value.id).toEqual({ agent: "echo", version: "1.0.0", scenario: "hello" });
    expect(loaded.value.raw.length).toBe(2);
    expect(loaded.value.cast?.events.length).toBe(1);
    expect(loaded.value.screens[0]!.name).toBe("001.json");
  });

  test("rejects fixtures that contradict their directory or reorder records", () => {
    const wrongMeta = memoryFs({ ...tree, "/f/echo/1.0.0/hello/meta.json": meta("echo", "2.0.0") });
    expect(loadFixture(wrongMeta, "/f/echo/1.0.0/hello")).toMatchObject({ ok: false });
    const reordered = memoryFs({ ...tree, "/f/echo/1.0.0/hello/raw.jsonl": `${say(3, "a")}\n${say(2, "b")}\n` });
    expect(loadFixture(reordered, "/f/echo/1.0.0/hello")).toMatchObject({ ok: false });
  });

  test("the decoder golden test passes, and reports mismatches by position", () => {
    const fs = memoryFs(tree);
    const fixture = loadFixture(fs, "/f/echo/1.0.0/hello");
    if (!fixture.ok) throw new Error(fixture.error);
    expect(runDecoderGolden(echo, fixture.value)).toEqual({ kind: "pass" });
    const changed = { ...fixture.value, expectedItems: [fixture.value.expectedItems![0]!, { changed: true }, { extra: true }] };
    const result = runDecoderGolden(echo, changed);
    expect(result.kind === "fail" && result.mismatches.map((m) => [m.index, m.actual === undefined])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  test("fixtures without an adapter are skipped, broken ones fail", () => {
    const fs = memoryFs({ ...tree, "/f/ghost/1.0.0/x/meta.json": meta("ghost"), "/f/ghost/1.0.0/x/raw.jsonl": "" });
    const reports = runFixtures(fs, "/f", [echo]);
    expect(reports.map((r) => [r.id.agent, r.decoder.kind, r.bridge.kind])).toEqual([
      ["echo", "pass", "skip"],
      ["ghost", "skip", "skip"],
    ]);
    const broken = runFixtures(memoryFs({ ...tree, "/f/echo/1.0.0/hello/raw.jsonl": "{oops\n" }), "/f", [echo]);
    expect(broken[0]!.decoder.kind).toBe("fail");
  });
});
