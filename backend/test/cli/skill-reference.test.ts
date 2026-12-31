import { expect, test } from "bun:test";
import { CLI_SUBCOMMANDS, renderCommandHelp, renderHelpText, renderSkillDoc } from "../../src/cli/catalog.js";
import { parseCliArgs } from "../../src/cli/index.js";
import { CLI_ABP_METHODS } from "../../src/ops/abp-policy.js";
import { ERROR_GUIDE } from "../../src/ops/cli-errors.js";
import { commandName, OP_USAGE } from "../../src/ops/cli-reference.js";
import { ERRORS, OPS } from "../../src/ops/index.js";

test("worktree rm guides callers through every lookup, dispatch and removal error", () => {
  const command = CLI_SUBCOMMANDS.find((cmd) => cmd.usage.startsWith("cove worktree rm "));
  const errors = OPS["worktree/remove"].errors;
  expect([...errors].sort()).toEqual(["conflict", "git_failed", "host_unreachable", "is_main_worktree", "not_a_repo", "not_found", "uncommitted_changes", "worktree_has_sessions"]);
  expect(command?.errors).toEqual(errors);
  expect(ERROR_GUIDE.conflict[1]).toContain("cove worktree ls --json");
});

test("help shows the node directory option for both service commands", () => {
  for (const doc of [renderCommandHelp(["node", "service"]), renderHelpText()]) {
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

const words = (usage: string) => commandName(usage).split(" ");
const BLAMES_PERSON = /humans?[ -]only|human in app|owner CLI|ask(?:ing)? (?:the (?:user|owner)|a person)|outside (?:an? )?(?:agent )?sessions?\b|run manually from a session/i;

test("cove help <command> explains each command, its output and every error it names", () => {
  for (const cmd of CLI_SUBCOMMANDS.filter((entry) => commandName(entry.usage))) {
    const doc = renderCommandHelp(words(cmd.usage));
    expect(doc).toContain(cmd.usage);
    expect(cmd.summary.length).toBeGreaterThan(12);
    expect(doc).toContain(cmd.summary);
    expect(cmd.output.length).toBeGreaterThan(10);
    expect(doc).toContain("Output: " + cmd.output);
    expect(doc).not.toMatch(BLAMES_PERSON);
    if (!cmd.errors.length) expect(cmd.diagnostic?.length).toBeGreaterThan(10);
    for (const err of cmd.errors) expect(doc).toContain(err + " — " + ERROR_GUIDE[err][1]);
  }
});

test("cove help call lists every operation the CLI may call and no other", () => {
  const doc = renderCommandHelp(["call"]) ?? "";
  const called = Object.entries(OPS).filter(([, spec]) => (spec.callers as readonly string[]).includes("cli"));
  expect(Object.keys(OP_USAGE).sort()).toEqual(called.map(([name]) => name).sort());
  for (const [name, spec] of called) {
    const row = doc.split("\n").find((line) => line.startsWith("| `" + name + "` |"));
    expect(row).toContain(spec.description.replaceAll("|", "\\|"));
    expect(row).toContain(OP_USAGE[name as keyof typeof OP_USAGE]);
    expect(row).toMatch(/\| \{[^|]*\} \| \{/);
  }
  for (const name of CLI_ABP_METHODS) expect(doc).toContain("| `" + name + "` (ABP) |");
  expect(doc).not.toContain("`presence/report`");
});

test("cove help errors explains every error and its recovery", () => {
  const doc = renderCommandHelp(["errors"]) ?? "";
  expect(doc.split("\n").find((line) => line.startsWith("| `invalid_credentials` |"))).toContain("ABP_SESSION_ID");
  for (const name of [...Object.keys(ERRORS), "input_draft"]) {
    const [meaning, action] = ERROR_GUIDE[name as keyof typeof ERROR_GUIDE];
    expect(meaning.length).toBeGreaterThan(10);
    expect(action.length).toBeGreaterThan(10);
    expect(doc).toContain("| `" + name + "` | " + meaning + " | " + action + " |");
  }
});

test("cove --help names every command and what they share", () => {
  const doc = renderHelpText();
  expect(doc).toMatch(/cove hub upgrade <version>.*local node socket/);
  expect(doc).toMatch(/admin socket.*status, setup, pair, release-token and upgrade without a version/);
  expect(doc).toMatch(/cove hub apns import.*writes the key file directly/);
  expect(doc).not.toMatch(BLAMES_PERSON);
  for (const cmd of CLI_SUBCOMMANDS) expect(doc).toContain("  " + cmd.usage + "\n");
});

test("the skill explains everyday commands, names the rest and stays short", () => {
  const doc = renderSkillDoc();
  for (const cmd of CLI_SUBCOMMANDS) {
    if (!cmd.setup) expect(doc).toContain("### `" + cmd.usage + "`\n" + cmd.summary + "\nOutput: " + cmd.output);
    else expect(doc).not.toContain(cmd.usage + "`\n");
  }
  const named = doc.split("\n").find((line) => line.startsWith("Read cove help before")) ?? "";
  for (const name of ["provider add", "model rm", "hub setup", "node join"]) expect(named).toContain("`cove " + name + "`");
  // Run bare, these two start a daemon.
  expect(named).not.toMatch(/`cove (?:hub|node)?`/);
  expect(doc).toContain("--service with a provider ID or exact name for the archived agent");
  expect(doc).not.toMatch(BLAMES_PERSON);
  // Every session that opens it pays for the whole text. Explain setup and errors in cove help instead.
  expect(Buffer.byteLength(doc)).toBeLessThan(24 * 1024);
});

test.each([
  [["help"], undefined],
  [["--help"], undefined],
  [
    ["help", "worktree", "rm"],
    ["worktree", "rm"],
  ],
  [
    ["worktree", "remove", "--help"],
    ["worktree", "rm"],
  ],
  [["task", "-h"], ["task"]],
  [
    ["help", "device", "list"],
    ["device", "ls"],
  ],
  [
    ["repo", "remove", "--help"],
    ["repo", "remove"],
  ],
  [["help", "errors"], ["errors"]],
] as const)("%j prints help", (argv, topic) => {
  const command = topic && renderCommandHelp(topic);
  expect(parseCliArgs(argv, { resolveCwd: (path = ".") => path, generateRequestId: () => "r" })).toEqual(topic ? { kind: "help", command: command! } : { kind: "help" });
});

test("--help after anything but a command is not taken for a question about it", () => {
  const parse = (...argv: string[]) => parseCliArgs(argv, { resolveCwd: (path = ".") => path, generateRequestId: () => "r" });
  expect(parse("send", "s1", "--help")).toMatchObject({ kind: "error" });
  expect(parse("send", "s1", "--", "--help")).toMatchObject({ kind: "call", params: { session: "s1" } });
  expect(parse("help", "nothing")).toMatchObject({ kind: "error", message: 'no such command: nothing (run "cove --help")' });
});
