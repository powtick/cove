// The import benchmark at a small size, in the gate: what it measures is
// right (every session imported, listed once, opened and paged back to the
// first turn), and a file's tail is read at once, not by reading the file
// to its end. Timings are not checked here; `bun tools/bench/import.ts`
// measures them at full size.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MemoryStore } from "@agent-bridge/conformance";
import { SqliteStore } from "../../dev/src/store/index.js";

import { LINE_BYTES, runImportBench } from "../src/import.js";

const SESSIONS = 30;
// Longer than one read (64 KiB), so a file has a head and a tail.
const LINES = 400;

describe("the import benchmark, small", () => {
  for (const [name, store] of [
    ["memory", () => new MemoryStore()],
    ["sqlite", () => new SqliteStore(new Database(":memory:"))],
  ] as const) {
    test(`on the ${name} store`, async () => {
      expect((LINES + 1) * LINE_BYTES).toBeGreaterThan(65_536);
      const result = await runImportBench({ sessions: SESSIONS, lines: LINES, store, pageLimit: 7, open: 2, historyTurns: 50 });
      expect([result.import.imported, result.import.skipped]).toEqual([SESSIONS, 0]);
      // The head, then the last chunk where the size says: two reads per file.
      expect(result.import.reads).toBe(2 * SESSIONS);
      expect([result.list.sessions, result.list.pages]).toEqual([SESSIONS, Math.ceil(SESSIONS / 7)]);
      expect(result.open.turns).toBe(2 * 50);
      expect(result.open.pagedTurns).toBe(2 * (LINES - 50));
    });
  }
});
