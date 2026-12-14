// Worktree names: the safe characters, and the two words the hub picks by request id.
import { describe, expect, test } from "bun:test";

import { WORKTREE_NAME_RE, WORKTREE_NAME_WORDS, worktreeNameFor } from "../../src/ops/index.js";

describe("WORKTREE_NAME_RE", () => {
  const cases: { name: string; ok: boolean }[] = [
    { name: "fix-login", ok: true },
    { name: "a", ok: true },
    { name: "x_1", ok: true },
    { name: "9lives", ok: true },
    { name: "a".repeat(64), ok: true },
    { name: "a".repeat(65), ok: false },
    { name: "", ok: false },
    { name: "Fix", ok: false },
    { name: "-x", ok: false },
    { name: "_x", ok: false },
    { name: "a/b", ok: false },
    { name: "..", ok: false },
    { name: "fix login", ok: false },
    { name: "修复", ok: false },
  ];
  for (const { name, ok } of cases) test(JSON.stringify(name), () => expect(WORKTREE_NAME_RE.test(name)).toBe(ok));
});

describe("worktreeNameFor", () => {
  const cases: { seed: string; name: string }[] = [
    { seed: "", name: "glad-salmon" },
    { seed: "req-1", name: "lively-finch" },
    { seed: "0193b2c4-7d1e-7a00-8f00-1234abcd5678", name: "stormy-owl" },
    { seed: "0193b2c4-7d1e-7a00-8f00-1234abcd5679", name: "bright-dingo" },
  ];
  for (const { seed, name } of cases) test(JSON.stringify(seed), () => expect(worktreeNameFor(seed)).toBe(name));

  test("every word is lower-case letters, used once, so every pair is a safe name", () => {
    const words = [...WORKTREE_NAME_WORDS.first, ...WORKTREE_NAME_WORDS.second];
    expect(words.filter((word) => !/^[a-z]+$/.test(word))).toEqual([]);
    expect(new Set(words).size).toBe(words.length);
    expect(WORKTREE_NAME_RE.test(`${WORKTREE_NAME_WORDS.first[0]}-${WORKTREE_NAME_WORDS.second[0]}`)).toBe(true);
  });

  test("request ids that differ in one place mostly get different names", () => {
    const seeds = Array.from({ length: 1000 }, (_, i) => `0193b2c4-7d1e-7a00-8f00-${String(i).padStart(12, "0")}`);
    expect(new Set(seeds.map(worktreeNameFor)).size).toBe(941);
  });
});
