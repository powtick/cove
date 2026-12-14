// The doctor's "agent installed" check on its own: a profile whose
// `program()` throws (the agent is not installed) must be reported, not
// thrown, so the other agents' reports still run.
import { expect, test } from "bun:test";

import { programCheck } from "../src/record/doctor.js";

test("an agent whose program() throws is a failed check with its message", () => {
  const check = programCheck("fake", () => {
    throw new Error("ENOENT: no such file or directory");
  });
  expect(check.name).toBe("agent installed");
  expect(check.ok).toBe(false);
  expect(check.detail).toContain("fake cannot be run");
  expect(check.detail).toContain("ENOENT");
});

test("an executable is the check's detail", () => {
  const check = programCheck("sh", () => "/bin/sh");
  expect(check.ok).toBe(true);
  expect(check.detail).toBe("/bin/sh");
});
