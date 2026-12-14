import { expect, test } from "bun:test";

import { runDetached } from "../src/shared/detached.js";

test("a detached task's failure reaches the sink with its name", async () => {
  const failures: [string, unknown][] = [];
  const error = new Error("boom");
  const failed = Promise.reject(error);
  runDetached("probe", failed, (task, reason) => failures.push([task, reason]));
  await failed.catch(() => undefined);
  await Promise.resolve();
  expect(failures).toEqual([["probe", error]]);
});
