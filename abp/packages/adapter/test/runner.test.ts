import { expect, test } from "bun:test";
import type { RawRecord } from "@agent-bridge/protocol";

import { type DecodeOutput, type Decoder, DecoderRunner, runDecoder } from "../src/index.js";

const at = (ms: number) => new Date(ms).toISOString();
const record = (seq: number, ms?: number): RawRecord => ({ seq, channel: "osc", data: { text: "" }, ...(ms === undefined ? {} : { observed_at: at(ms) }) });

/** A decoder that asks to be woken 100 ms after each record and logs what it was called with. */
function waking(log: string[]): Decoder {
  return {
    version: "1",
    decode(r) {
      log.push(`decode ${r.seq}`);
      return { events: [], wake_at: Date.parse(r.observed_at ?? at(0)) + 100 };
    },
    tick(now) {
      log.push(`tick ${now}`);
      return { events: [] };
    },
  };
}

test("timers run before the record whose time has passed them, one deadline at a time, at the deadline", () => {
  const log: string[] = [];
  const ticks: number[] = [];
  runDecoder(waking(log), [record(1, 1000), record(2, 1050), record(3, 1500)], (_out: DecodeOutput, atMs?: number) => {
    if (atMs !== undefined) ticks.push(atMs);
  });
  // 1050 is before 1100: no tick; 1500 passes 1100 (from 1) — the wake from 2 (1150) was merged into the earlier one.
  expect(log).toEqual(["decode 1", "decode 2", "tick 1100", "decode 3"]);
  expect(ticks).toEqual([1100]);
});

test("a log that is over drains its timers; records without a time run none", () => {
  const log: string[] = [];
  const runner = runDecoder(waking(log), [record(1, 1000)], () => {}, { drain: true });
  expect(log).toEqual(["decode 1", "tick 1100"]);
  expect(runner.wakeAt).toBeUndefined();
  const untimed: string[] = [];
  runDecoder(waking(untimed), [record(1, 1000), record(2)], () => {});
  expect(untimed).toEqual(["decode 1", "decode 2"]);
});

test("a decoder that throws gives nothing for that call and is reported", () => {
  const failures: (number | undefined)[] = [];
  const runner = new DecoderRunner(
    {
      version: "1",
      decode: (r) => {
        if (r.seq === 2) throw new Error("bad record");
        return { events: [] };
      },
    },
    (_error, r) => failures.push(r?.seq),
  );
  const outputs: DecodeOutput[] = [];
  for (const r of [record(1, 1), record(2, 2), record(3, 3)]) runner.decode(r, (out) => outputs.push(out));
  expect(outputs.length).toBe(3);
  expect(failures).toEqual([2]);
});
