import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatManifest, previousManifest, type RecordManifest } from "../src/record/manifest.js";

const full: RecordManifest = {
  agent: "echo",
  version: "1.0.0",
  platform: "linux-x64",
  date: "2026-01-01T00:00:00Z",
  model: "test",
  scenarios: [
    { scenario: "answer", ok: true },
    { scenario: "retry", ok: false, detail: "first failure" },
    { scenario: "other", ok: false, detail: "unrelated failure" },
    { scenario: "skip", ok: true },
  ],
  skipped: { skip: "unsupported" },
};

test("a named recording replaces only attempted outcomes and keeps the order and skip reasons", () => {
  const dir = mkdtempSync(join(tmpdir(), "record-manifest-"));
  const path = join(dir, "record.json");
  try {
    expect(previousManifest(path, true, full)).toBeUndefined();
    writeFileSync(path, formatManifest(full));
    const retry = {
      ...full,
      date: "2026-01-02T00:00:00Z",
      scenarios: [
        { scenario: "retry", ok: true },
        { scenario: "answer", ok: false, detail: "new failure" },
        { scenario: "added", ok: true },
      ],
    };
    const merged = JSON.parse(formatManifest(retry, previousManifest(path, true, retry)));
    expect(merged).toEqual({ ...retry, scenarios: [retry.scenarios[1], retry.scenarios[0], full.scenarios[2], full.scenarios[3], retry.scenarios[2]] });
    expect(JSON.parse(formatManifest(retry, previousManifest(path, false, retry)))).toEqual(retry);
    expect(() => previousManifest(path, true, { ...retry, model: "other" })).toThrow("model");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
