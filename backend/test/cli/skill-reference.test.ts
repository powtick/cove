import { expect, test } from "bun:test";
import { CLI_SUBCOMMANDS, renderHelpText, renderSkillDoc } from "../../src/cli/catalog.js";
import { CLI_ABP_METHODS } from "../../src/ops/abp-policy.js";
import { ERROR_GUIDE } from "../../src/ops/cli-errors.js";
import { OP_USAGE } from "../../src/ops/cli-reference.js";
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

test("model add lists not_found for an unknown provider", () => {
  const command = CLI_SUBCOMMANDS.find((cmd) => cmd.usage.startsWith("cove model add "));
  expect(command?.errors).toContain("not_found");
});

test.each([
  ["rename", /display title.*--name stay the same/],
  ["audit", /--session filters by the affected session.*cove audit --json.*actor.*session.*device.*client.*task/],
  ["provider add", /credentials encrypted on the hub/],
  ["provider edit", /future launches.*Omit credentials to keep them/],
  ["provider rm", /immediately .*credentials.*service_removed/],
  ["model add", /provider's menu.*launches across the domain/],
  ["model edit", /model settings used by future launches/],
  ["model rm", /saved launch.*service_removed/],
  ["domain rename", /every device.*App/],
  ["backup run", /only backup slot/],
  ["hub upgrade <version>", /restart.*hub.*online nodes/],
  ["hub upgrade [--bundle", /restart.*online nodes.*matches the running hub version.*no round starts.*older nodes.*--stage-only requires --bundle.*caches/],
  ["hub release-token", /stdin.*release check.*saved token remains/],
  ["hub apns import", /replace.*APNs key file/],
  ["update retry", /restart.*hub.*online nodes/],
  ["doctor", /--fix .*hooks and skills.*restart idle hc/],
] as const)("%s explains its effects in the shared command reference", (name, impact) => {
  const cmd = CLI_SUBCOMMANDS.find((entry) => entry.usage.startsWith(`cove ${name} `));
  expect(cmd).toBeDefined();
  expect(cmd?.errors).not.toContain("forbidden");
  expect(`${cmd?.summary} ${cmd?.output}`).toMatch(impact);
});

test("help and the skill explain each command, operation, fixed error and its recovery", () => {
  for (const doc of [renderSkillDoc(), renderHelpText()]) {
    expect(doc).toMatch(/cove hub upgrade <version>.*local node socket/);
    expect(doc).toMatch(/admin socket.*status, setup, pair, release-token and upgrade without a version/);
    expect(doc).toMatch(/cove hub apns import.*writes the key file directly/);
    expect(doc).not.toMatch(/humans?[ -]only|human in app|owner CLI|ask(?:ing)? (?:the (?:user|owner)|a person)|outside (?:an? )?(?:agent )?sessions?\b|run manually from a session/i);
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
      expect(row).toStartWith("| `" + name + "` | " + (spec.callers.includes("cli") ? "CLI" : "App") + " |");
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
