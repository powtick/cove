import { describe, expect, test } from "bun:test";
import { isConfirmedLocalSendFailure, LocalSendNoticeTracker, localSendNoticeId } from "../src/renderer/src/data/local-send-notice";
import type { LocalSendNotice } from "../src/shared/bridge";

const HUB = "hub-1";
const KEY = `${HUB}/s-1`;

function makeNotice(inputId: string, sound = true): LocalSendNotice {
  return {
    id: localSendNoticeId(HUB, inputId),
    hub_id: HUB,
    session: "s-1",
    title: "Fix stream",
    device: "Mac mini",
    agent: "codex",
    body: "Couldn't send: Mac mini is offline",
    sound,
  };
}

describe("confirmed local send-failure classification & deduplication", () => {
  test("notifies only for definitive pre-acceptance failures; ignores queued, uncertain, cancelled, and hub-accepted inputs", () => {
    expect(isConfirmedLocalSendFailure({ unsent: "host_unreachable" })).toBe(true);
    expect(isConfirmedLocalSendFailure({ unsent: "delivery_timeout" })).toBe(true);
    expect(isConfirmedLocalSendFailure({ unsent: "queue_full", final: true })).toBe(true);
    expect(isConfirmedLocalSendFailure({ unsent: "custom_refusal", final: true })).toBe(true);

    expect(isConfirmedLocalSendFailure({})).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "not_connected" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "timed_out" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "connection_lost" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "delivery_unknown" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "delivery_unconfirmed" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "result_unknown" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ unsent: "cancelled" })).toBe(false);
    // Already accepted by hub/bridge: hub owns notifications to avoid double alerts.
    expect(isConfirmedLocalSendFailure({ accepted: true, unsent: "send_failed" })).toBe(false);
    expect(isConfirmedLocalSendFailure({ accepted: true, final: true, unsent: "queue_full" })).toBe(false);
  });

  test("deduplicates per input id and withdraws on input clear, session view, or domain leave", () => {
    const shown: LocalSendNotice[] = [];
    const withdrawn: string[][] = [];
    const tracker = new LocalSendNoticeTracker({
      show: (n) => shown.push(n),
      withdraw: (ids) => withdrawn.push([...ids]),
    });

    const n1 = makeNotice("inp-1");
    expect(tracker.post(KEY, "inp-1", n1)).toBe(true);
    expect(tracker.post(KEY, "inp-1", n1)).toBe(false);
    expect(shown).toHaveLength(1);

    tracker.withdrawInput(KEY, "inp-1");
    expect(withdrawn).toEqual([[n1.id]]);
    // After withdrawing, another failure for a fresh send can post cleanly.
    const n2 = makeNotice("inp-2", false);
    const n3 = makeNotice("inp-3", true);
    expect(tracker.post(KEY, "inp-2", n2)).toBe(true);
    expect(tracker.post(KEY, "inp-3", n3)).toBe(true);

    // Viewing the session withdraws every active local send-failure alert for it.
    tracker.withdrawSession(KEY);
    expect(withdrawn.at(-1)?.sort()).toEqual([n2.id, n3.id].sort());

    // Leaving a domain clears every session under that domain only.
    const otherKey = "hub-2/s-9";
    tracker.post(KEY, "inp-4", makeNotice("inp-4"));
    tracker.post(otherKey, "inp-9", { ...makeNotice("inp-9"), id: localSendNoticeId("hub-2", "inp-9"), hub_id: "hub-2", session: "s-9" });
    tracker.withdrawDomain(HUB);
    expect(withdrawn.at(-1)).toEqual([localSendNoticeId(HUB, "inp-4")]);
  });
});
