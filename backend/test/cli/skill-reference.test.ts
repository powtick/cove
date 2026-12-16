import { expect, test } from "bun:test";
import { CLI_SUBCOMMANDS, renderHelpText, renderSkillDoc } from "../../src/cli/catalog.js";
import { CLI_ABP_METHODS } from "../../src/ops/abp-policy.js";
import { OP_USAGE } from "../../src/ops/cli-commands.js";
import { ERROR_GUIDE } from "../../src/ops/cli-errors.js";
import { ERRORS, OPS } from "../../src/ops/index.js";

test("worktree rm guides callers through every lookup, dispatch and removal error", () => {
  const command = CLI_SUBCOMMANDS.find((cmd) => cmd.usage.startsWith("cove worktree rm "));
  const errors = OPS["worktree/remove"].errors;
  expect([...errors].sort()).toEqual(["conflict", "git_failed", "host_unreachable", "is_main_worktree", "not_a_repo", "not_found", "uncommitted_changes", "worktree_has_sessions"]);
  expect(command?.errors).toEqual(errors);
  expect(ERROR_GUIDE.conflict[1]).toContain("cove worktree ls --json");
});

test("help and the skill show the node directory option for both service commands", () => {
  for (const doc of [renderSkillDoc(), renderHelpText()]) {
    expect(doc).toContain("cove node service install [--node-dir dir] [--no-start]");
    expect(doc).toContain("cove node service uninstall [--node-dir dir]");
  }
});

test("help and the skill explain each command, operation, fixed error and its recovery", () => {
  for (const doc of [renderSkillDoc(), renderHelpText()]) {
    for (const cmd of CLI_SUBCOMMANDS) {
      expect(doc).toContain(cmd.usage);
      expect(cmd.summary.length).toBeGreaterThan(12);
      expect(doc).toContain(cmd.summary);
      expect(cmd.output.length).toBeGreaterThan(10);
      expect(doc).toContain("Output: " + cmd.output);
      if (!cmd.errors.length) expect(cmd.diagnostic?.length).toBeGreaterThan(10);
      for (const err of cmd.errors) expect(doc).toContain(err + " — " + ERROR_GUIDE[err][1]);
    }
    for (const [name, spec] of Object.entries(OPS)) {
      const row = doc.split("\n").find((line) => line.startsWith("| `" + name + "` |"));
      expect(row).toContain(spec.description.replaceAll("|", "\\|"));
      expect(row).toContain(OP_USAGE[name as keyof typeof OPS]);
      expect(row).toMatch(/\| \{[^|]*\} \| \{/);
      if (spec.human_only) expect(row).toMatch(/Human in App|Owner CLI/);
    }
    expect(doc).toContain('{key="backup", value, version} or {key="connection", value, version}');
    expect(doc).toContain("Without it, Cove uses the agent's own login on the target device and never inherits the caller's service.");
    expect(doc).toContain("--service with a provider ID or exact name for the archived agent");
    for (const name of CLI_ABP_METHODS) expect(doc).toContain("| `" + name + "` | CLI (ABP)");
    const identityError = doc.split("\n").find((line) => line.startsWith("| `invalid_credentials` |"));
    expect(identityError).toContain("ABP_SESSION_ID");
    for (const name of [...Object.keys(ERRORS), "input_draft"]) {
      const [meaning, action] = ERROR_GUIDE[name as keyof typeof ERROR_GUIDE];
      expect(meaning.length).toBeGreaterThan(10);
      expect(action.length).toBeGreaterThan(10);
      expect(doc).toContain("| `" + name + "` | " + meaning + " | " + action + " |");
    }
  }
});
