import { describe, expect, test } from "bun:test";
import { detachedFailures, runDetached } from "../src/shared/detached";

describe("detached tasks", () => {
  test("a failure reaches the sink with the task's name", async () => {
    const failures: [string, unknown][] = [];
    const error = new Error("boom");
    const failed = Promise.reject(error);
    runDetached("probe", failed, (task, reason) => failures.push([task, reason]));
    await failed.catch(() => undefined);
    await Promise.resolve();
    expect(failures).toEqual([["probe", error]]);
  });

  test("with no sink of its own the failure is kept, and a missing promise is no failure", async () => {
    const failed = Promise.reject(new TypeError("no clipboard"));
    runDetached("detached-probe", failed);
    runDetached("detached-probe", undefined);
    await failed.catch(() => undefined);
    await Promise.resolve();
    // The list is capped and shared with what other tests in this process left.
    expect(detachedFailures().filter(({ task }) => task === "detached-probe")).toEqual([{ task: "detached-probe", error: "TypeError: no clipboard" }]);
  });
});
