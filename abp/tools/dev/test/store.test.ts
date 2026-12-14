import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { storeSuite } from "@agent-bridge/conformance";
import type { EventEnvelope, RawRecord } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";

import { closeStore, openStore, STORE_FILE } from "../src/store/open.js";

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "abp-dev-store-"));
  dirs.push(dir);
  return join(dir, STORE_FILE);
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("the dev tool's store keeps the storage rules", () => {
  for (const c of storeSuite(() => openStore(fresh()))) test(c.name, c.run);
});

describe("the dev tool's store on disk", () => {
  const raw: RawRecord = { seq: 1, channel: "hook", label: "Stop", observed_at: "2026-01-02T03:04:05.678Z", data: { text: '{"a":"é"}' } };
  const event: EventEnvelope = { session: "codex:abc", epoch: 1, seq: 1, event: { type: "session_updated", patch: { capabilities: { "session.steering@1": { joins: "immediate" } } } } };
  const term: TermEntry = { seq: 1, at_ms: 1000, kind: "output", bytes: Uint8Array.of(0x1b, 0x5b, 0x48, 0xff) };

  test("one database file per run; a store opened on it later reads back what an earlier one wrote", async () => {
    const path = fresh();
    const first = openStore(path);
    expect(existsSync(path)).toBe(true);
    await first.appendRaw("codex:abc", raw);
    await first.beginEpoch("codex:abc", 1, "codex/terminal@0");
    await first.appendEvent("codex:abc", event);
    await first.appendTerm("codex:abc", term);
    await first.writeCursor("codex:abc", "/path/to/file.jsonl", { offset: 10 });
    await first.writeCursor("codex:abc", "/path/to/file.jsonl", { offset: 32, ident: "x" });
    const turn = { id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: "2026-01-02T03:04:05.678Z" } as const;
    await first.putTurn("codex:abc", 1, turn);
    const summary = {
      id: "codex:abc",
      agent: { id: "codex", support: "untested" },
      source: "terminal",
      state: { presence: "exited", activity: "idle", since: "2026-01-02T03:04:05.678Z", fresh: false },
      pending_interactions: 0,
      pending_inputs: 0,
      read_only: true,
      created_at: "2026-01-02T03:04:05.678Z",
      updated_at: "2026-01-02T03:04:05.678Z",
      last_activity_at: "2026-01-02T03:04:05.678Z",
    } as const;
    await first.putSummary(summary);
    closeStore(first);

    const second = openStore(path);
    expect(second.sessions()).toEqual(["codex:abc"]);
    expect(await second.readRaw("codex:abc")).toEqual([raw]);
    expect(await second.readEvents("codex:abc", 1)).toEqual([event]);
    expect(await second.readTerm("codex:abc")).toEqual([term]);
    expect(await second.head("codex:abc")).toEqual({ raw_seq: 1, epoch: 1, event_seq: 1, term_seq: 1, cursors: { "/path/to/file.jsonl": { offset: 32, ident: "x" } }, decoder: "codex/terminal@0" });
    expect((await second.readTurns("codex:abc", 1, { limit: 5 })).turns).toEqual([turn]);
    expect((await second.listSummaries({ limit: 5 })).summaries).toEqual([summary]);
    // Ordering survives the restart.
    await expect(second.appendRaw("codex:abc", { ...raw, seq: 1 })).rejects.toThrow();
    await second.appendRaw("codex:abc", { ...raw, seq: 2 });
    closeStore(second);
  });
});
