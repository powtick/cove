import { describe, expect, test } from "bun:test";
import { NOTIFY_HEARTBEAT_MS, PUSH_ESCALATE_MS } from "@cove/backend/ops";
import { IdleWatch } from "../src/main/idle";
import { Activity, IDLE_SAMPLE_MS, PushTimingSchema } from "../src/shared/presence";
import { FakeClock } from "./hub-fakes";

test("partial hello timing overrides only what the hub publishes", () => {
  expect(PushTimingSchema.parse({ presence_report_interval_ms: 7000 })).toEqual({ notify_heartbeat_ms: NOTIFY_HEARTBEAT_MS, push_escalate_ms: PUSH_ESCALATE_MS, presence_report_interval_ms: 7000 });
});

const timing = PushTimingSchema.parse({});
const AWAY_AFTER_MS = timing.push_escalate_ms;
function setup() {
  const clock = new FakeClock();
  /** When the last keyboard or mouse input was. */
  let lastInput = clock.now();
  const told: boolean[] = [];
  const activity = new Activity(clock, timing, (active) => told.push(!active));
  const watch = new IdleWatch({ clock, idle: () => clock.now() - lastInput, tell: (sample) => activity.sample(sample) });
  return {
    clock,
    told,
    watch,
    /** Input a second after the last reading. */
    input: () => {
      clock.t += 1_000;
      lastInput = clock.now();
    },
  };
}

describe("the computer's idle time (main process, push.md “By presence”)", () => {
  test("says where the person is at once, then only input and crossing AWAY_AFTER_MS", () => {
    const h = setup();
    h.watch.start();
    expect(h.told).toEqual([false]);
    // No input: nothing until the threshold, then `true` once.
    for (let i = 1; i < AWAY_AFTER_MS / IDLE_SAMPLE_MS; i++) h.clock.next();
    expect(h.told).toEqual([false]);
    h.clock.next();
    expect(h.told).toEqual([false, true]);
    h.clock.next();
    h.clock.next();
    expect(h.told).toEqual([false, true]);
    // Input: back at the next reading, and coalesced while it continues.
    h.input();
    h.clock.next();
    expect(h.told).toEqual([false, true, false]);
    h.clock.next();
    expect(h.told).toEqual([false, true, false]);
    h.input();
    h.clock.next();
    expect(h.told).toEqual([false, true, false]);
  });

  test("an away person is told as such when the window comes; stop ends the readings", () => {
    const h = setup();
    h.clock.t += AWAY_AFTER_MS;
    h.watch.start();
    expect(h.told).toEqual([true]);
    expect(h.clock.pending()).toEqual([IDLE_SAMPLE_MS]);
    h.watch.stop();
    expect(h.clock.pending()).toEqual([]);
    // Opening another window does not resend a domain’s unchanged state.
    h.watch.start();
    h.watch.start();
    expect(h.told).toEqual([true]);
    expect(h.clock.pending()).toEqual([IDLE_SAMPLE_MS]);
  });
});
