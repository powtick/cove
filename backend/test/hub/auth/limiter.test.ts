// Pairing and node-join attempts per source address (docs/architecture/api.md §5.1): a few free failures, then a
// wait that doubles up to the longest. Pure: every check passes the time in.

import { describe, expect, test } from "bun:test";

import { AddressLimiter } from "../../../src/hub/auth/limiter.js";
import { CODE_BACKOFF_BASE_MS, CODE_BACKOFF_MAX_MS, CODE_FAILURE_WINDOW_MS, CODE_FREE_FAILURES_PER_ADDRESS } from "../../../src/shared/constants.js";

const T0 = 1_000_000;

describe("address limiter", () => {
  test("the free failures do not wait; the next one does, and the wait doubles", () => {
    const limiter = new AddressLimiter();
    for (let i = 0; i < CODE_FREE_FAILURES_PER_ADDRESS; i++) {
      expect(limiter.check("a", T0 + i)).toEqual({ ok: true });
      limiter.fail("a", T0 + i);
    }
    expect(limiter.check("a", T0 + CODE_FREE_FAILURES_PER_ADDRESS)).toEqual({ ok: true });
    limiter.fail("a", T0 + CODE_FREE_FAILURES_PER_ADDRESS);
    expect(limiter.check("a", T0 + CODE_FREE_FAILURES_PER_ADDRESS)).toEqual({ ok: false, retry_after_s: CODE_BACKOFF_BASE_MS / 1000 });
    limiter.fail("a", T0 + CODE_FREE_FAILURES_PER_ADDRESS);
    expect(limiter.check("a", T0 + CODE_FREE_FAILURES_PER_ADDRESS)).toEqual({ ok: false, retry_after_s: (CODE_BACKOFF_BASE_MS * 2) / 1000 });
  });

  test("the wait is capped; a success clears the address's failures", () => {
    const limiter = new AddressLimiter();
    for (let i = 0; i < CODE_FREE_FAILURES_PER_ADDRESS + 20; i++) limiter.fail("a", T0);
    expect(limiter.check("a", T0)).toEqual({ ok: false, retry_after_s: CODE_BACKOFF_MAX_MS / 1000 });
    limiter.succeed("a");
    expect(limiter.check("a", T0)).toEqual({ ok: true });
    expect(limiter.size).toBe(0);
  });

  test("a refused attempt is not counted; addresses are separate", () => {
    const limiter = new AddressLimiter();
    for (let i = 0; i <= CODE_FREE_FAILURES_PER_ADDRESS; i++) limiter.fail("a", T0);
    expect(limiter.check("a", T0).ok).toBe(false);
    expect(limiter.check("b", T0)).toEqual({ ok: true });
  });

  test("once a whole window has passed after the wait, the count starts over", () => {
    const limiter = new AddressLimiter();
    for (let i = 0; i <= CODE_FREE_FAILURES_PER_ADDRESS; i++) limiter.fail("a", T0);
    const after = T0 + CODE_BACKOFF_BASE_MS + CODE_FAILURE_WINDOW_MS;
    expect(limiter.check("a", after)).toEqual({ ok: true });
    limiter.fail("a", after);
    expect(limiter.check("a", after)).toEqual({ ok: true });
  });

  test("prune forgets expired entries and keeps live ones", () => {
    const limiter = new AddressLimiter();
    limiter.fail("old", T0);
    limiter.fail("new", T0 + CODE_FAILURE_WINDOW_MS);
    limiter.prune(T0 + CODE_FAILURE_WINDOW_MS + 1);
    expect(limiter.size).toBe(1);
    expect(limiter.check("new", T0 + CODE_FAILURE_WINDOW_MS + 1)).toEqual({ ok: true });
  });
});
