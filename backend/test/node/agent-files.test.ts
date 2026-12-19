import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { REQUIRED_HOOKS } from "@agent-bridge/adapter-codex";
import { ownsHookCommand, planHooks } from "../../src/node/integrations/plan.js";
import { reconcileAgentFiles } from "../../src/node/integrations/reconcile.js";
import { AGENT_HOOKS } from "../../src/shared/agent-hooks.js";
import { commandWord, shellWord } from "../../src/shared/shell-word.js";
import { posixHost } from "../support/platform.js";

const hookPlatform = "linux" as const;

function guarded(command: string) {
  return (
    '[ -n "$ABP_SESSION_ID$HC_TERMINAL_ID" ] || exit 0; [ -n "$COVE_NODE_DIR" ] || export COVE_NODE_DIR=' + shellWord("/node's data") + '; [ -S "$COVE_NODE_DIR/cli.sock" ] || exit 0; exec ' + command
  );
}

test("only a managed executable, source invocation or exact shell guard belongs to the installer", () => {
  const source = "'/bun dir/bun' --conditions=source '/code dir/cli.ts' hook codex";
  for (const command of [source, guarded(source), guarded("/old/cove hook agy")]) expect(ownsHookCommand(command, hookPlatform)).toBe(true);
  for (const command of ["cove hook retired-agent", "  '/old disk/cove' hook a1-b  ", '"/a/cove" "hook" codex', "/an\\ old/cove hook claude-code", shellWord("/it's here/cove") + " hook agy"]) {
    expect(ownsHookCommand(command, hookPlatform)).toBe(true);
  }
  for (const command of [
    "x-cove hook agy",
    "cove hooks agy",
    "cove hook A",
    "cove hook 2",
    "cove hook a_b",
    "cove hook agy Stop",
    "cove hook agy > out",
    "cove hook agy; foo",
    "sh -c 'cove hook agy'",
    "'cove hook agy",
    "other | cove hook agy",
    "cove hook",
    "bun --conditions=source /code/cli.ts hook codex",
    source.replace("cli.ts", "mine.ts"),
    source.replace("--conditions=source", "--preload"),
    guarded(source).replace("exit 0", "exit 1"),
    guarded(source).replace("/cli.sock", "/user.sock"),
    guarded(source) + "; echo mine",
    guarded("/bin/other hook agy"),
  ]) {
    expect(ownsHookCommand(command)).toBe(false);
  }
});

for (const [agent, source] of AGENT_HOOKS) {
  const target = source.targets({ facts: { home: "/fixture" } })[0]!;
  const cmd = (command: string) => ({ type: "command", command });
  const user = cmd("my-tool hook agy");
  const old = cmd("'/old volume/cove' hook a-removed-agent");
  const legacy = cmd("curl -H 'X-ABP-Agent: " + agent + "' ...");
  const group = (hooks: object[]) => ({ matcher: "*", hooks });
  const stale: object[] = [old, old, legacy, cmd(guarded("/old/cove hook " + agent)), cmd(guarded("/bin/bun '--conditions=source' /old/cli.ts hook " + agent))];
  if (agent === "claude-code") stale.push({ type: "http", headers: { "X-ABP-Agent": agent } });
  const extra = agent === "claude-code" ? { model: "mine", permissions: {} } : { description: "my hooks" };
  const pristine = agent === "agy" ? { one: { Stop: [user], PreToolUse: [group([user])] }, empty: {} } : { ...extra, hooks: { Stop: [group([user])], PreToolUse: [group([user])] } };
  const mixed =
    agent === "agy"
      ? { one: { Stop: [...stale, user], PreToolUse: [group([user, ...stale])], Gone: [old] }, cove: { Stop: [user] }, empty: {} }
      : { ...extra, hooks: { Stop: [group(stale), group([user])], PreToolUse: [group([user, ...stale])], Gone: [group([old])] } };

  for (const [label, existing] of [
    ["absent", undefined],
    ["user only", JSON.stringify(pristine)],
    ["mixed old, duplicate and foreign entries", JSON.stringify(mixed)],
  ] as const) {
    test(agent + " reconciles " + label + " idempotently and removes only owned entries", () => {
      const run = (input: string | undefined, mode: "install" | "uninstall") => {
        const result = planHooks({ source, target, agent, bin: "/new path/cove" }, input, mode, hookPlatform);
        if (!result.ok) throw new Error(result.error);
        return result.value;
      };
      const first = run(existing, "install");
      expect(first.changed).toBe(true);
      expect(first.after.split(JSON.stringify("'/new path/cove' hook " + agent)).length - 1).toBe(source.required.length);
      expect(first.after).not.toContain("COVE_NODE_DIR");
      if (existing) expect(JSON.parse(run(existing, "uninstall").after)).toEqual(pristine);
      expect(run(first.after, "install")).toMatchObject({ changed: false, after: first.after });
      const removed = run(first.after, "uninstall");
      expect(JSON.parse(removed.after)).toEqual(existing === undefined ? {} : pristine);
      expect(run(removed.after, "uninstall")).toMatchObject({ changed: false, after: removed.after });
    });
  }
}
test("unrelated source spellings, key order and whitespace survive hook edits", () => {
  const source = AGENT_HOOKS.get("claude-code")!;
  const raw = String.raw`{"z" : 9007199254740993123,  "hooks" : {"Stop":[{"hooks":[{"type":"command","command":"cove hook old"},{"type":"command", "command":"user\u002fscript"}]}]}, "2" : {"string":"a\u0062"}}`;
  const plan = planHooks({ source, target: source.targets({})[0]!, agent: "claude-code", bin: "/bin/cove" }, raw, "install", hookPlatform);
  expect(plan.ok && plan.value.after).toContain('"z" : 9007199254740993123,  "hooks" : ');
  expect(plan.ok && plan.value.after).toContain(String.raw`{"type":"command", "command":"user\u002fscript"}`);
  expect(plan.ok && plan.value.after).toContain(String.raw`, "2" : {"string":"a\u0062"}`);
});

async function withHome(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "cove-integrations-"));
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
async function executable(home: string, dir: string, name = "cove") {
  const path = join(home, dir, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "", { mode: 0o755 });
  return path;
}

const clock = { now: () => 1000 };
test("a symlinked installation and the running executable produce identical hook and skill files", () =>
  withHome(async (homeDir) => {
    const codexHome = join(homeDir, ".codex");
    const physical = join(homeDir, "release", "cove");
    const linkedDir = join(homeDir, "linked release");
    const alias = join(homeDir, "cove");
    await mkdir(dirname(physical));
    await mkdir(codexHome);
    await writeFile(physical, "", { mode: 0o755 });
    await symlink(dirname(physical), linkedDir);
    await symlink(join(linkedDir, "cove"), alias);
    const bin = await realpath(physical);
    const hooks = join(codexHome, "hooks.json");
    const skill = join(codexHome, "skills", "cove", "SKILL.md");
    await reconcileAgentFiles({ homeDir, clock, bin: alias }, "install");
    expect(JSON.parse(await readFile(hooks, "utf8")).hooks.SessionStart[0].hooks[0].command).toBe(commandWord(bin, process.platform) + " hook codex");
    expect(await readFile(skill, "utf8")).toContain(commandWord(bin, process.platform));
    const before = [(await stat(hooks)).ino, (await stat(skill)).ino];
    for (const path of [join(linkedDir, "cove"), bin]) {
      const statuses = await reconcileAgentFiles({ homeDir, clock, bin: path }, "install");
      expect(statuses.filter((file) => file.agent === "codex").map((file) => file.state)).toEqual(["ok", "ok"]);
    }
    expect([(await stat(hooks)).ino, (await stat(skill)).ino]).toEqual(before);
    expect((await readdir(codexHome)).sort()).toEqual(["config.toml", "hooks.json", "skills"]);
  }));

test("temporary homes, permission-preserving atomic updates, concurrent edits, backup retention and uninstall", () =>
  withHome(async (homeDir) => {
    const codexHome = join(homeDir, "custom");
    const path = join(codexHome, "hooks.json");
    await mkdir(codexHome);
    const options = { homeDir, codexHome, clock, bin: await executable(homeDir, "a") };
    const inspect = await reconcileAgentFiles(options, "check");
    expect(inspect.filter((s) => s.kind === "hooks").map((s) => s.state)).toEqual(["skipped", "needs_repair", "skipped"]);
    expect(await readdir(codexHome)).toEqual([]);
    expect((await reconcileAgentFiles(options, "install")).find((s) => s.kind === "hooks" && s.agent === "codex")?.state).toBe("repaired");
    expect((await readdir(homeDir)).sort()).toEqual(["a", "custom"]);
    const external = '{"hooks":{},"description":"edit 1000000000000000001"}\n';
    await chmod(path, 0o640);
    let raced = false;
    await reconcileAgentFiles(
      {
        ...options,
        bin: await executable(homeDir, "moved"),
        beforeCompare: async () => {
          if (!raced) {
            raced = true;
            await writeFile(path, external);
          }
        },
      },
      "install",
    );
    expect(await readFile(path, "utf8")).toContain("1000000000000000001");
    expect(await readFile(join(codexHome, "hooks.json.cove-backup-1000"), "utf8")).toBe(external);
    if (posixHost) expect((await stat(path)).mode & 0o777).toBe(0o640);
    for (const prefix of ["b", "c", "d", "e"]) await reconcileAgentFiles({ ...options, bin: await executable(homeDir, prefix) }, "install");
    const backups = () => readdir(codexHome).then((names) => names.filter((n) => n.startsWith("hooks.json.cove-backup-")));
    expect(await backups()).toHaveLength(3);
    const before = await stat(path);
    const saved = await backups();
    await reconcileAgentFiles({ ...options, bin: join(homeDir, "e", "cove") }, "install");
    expect((await stat(path)).ino).toBe(before.ino);
    expect(await backups()).toEqual(saved);
    await reconcileAgentFiles(options, "uninstall");
    const clean = await readFile(path, "utf8");
    expect(clean).toContain("1000000000000000001");
    expect(clean).not.toContain("/cove");
    const after = await stat(path);
    await reconcileAgentFiles(options, "uninstall");
    expect((await stat(path)).ino).toBe(after.ino);
  }));

test("corrupt configuration retains every byte and reports the reason in all modes", () =>
  withHome(async (homeDir) => {
    const path = join(homeDir, ".codex", "hooks.json");
    await mkdir(dirname(path));
    const bin = await executable(homeDir, "bin");
    for (const bytes of [
      Buffer.from(""),
      Buffer.from(" "),
      Buffer.from("[]"),
      Buffer.from("{"),
      Buffer.from([0xff]),
      Buffer.from('{"hooks":{"Stop":"bad"}}'),
      Buffer.from('{"hooks":{},"hooks":{}}'),
      Buffer.from('{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"mine","timeout":5.0}]}]}}'),
      Buffer.from('{"hooks":{"Stop":[{"hooks":[{"type":"http","url":"mine"}]}]}}'),
    ]) {
      await writeFile(path, bytes);
      for (const mode of ["check", "install", "uninstall"] as const) {
        const result = (await reconcileAgentFiles({ homeDir, clock, bin }, mode)).find((s) => s.agent === "codex" && s.kind === "hooks");
        expect(result).toMatchObject({ state: "corrupt", reason: expect.any(String) });
        expect(await readFile(path)).toEqual(bytes);
        expect((await readdir(dirname(path))).filter((n) => n.startsWith("hooks"))).toEqual(["hooks.json"]);
      }
    }
  }));

test.skipIf(!posixHost)("source hooks invoke only the literal Bun entry and hook arguments, without setting the node directory", () =>
  withHome(async (homeDir) => {
    const dir = "a ' quoted $ path";
    const bin = await executable(homeDir, dir, "bun");
    await writeFile(bin, '#!/bin/sh\nprintf "%s\\n" "$@" "$COVE_NODE_DIR"\n');
    const script = join(dirname(bin), "cli.ts");
    const nodeDir = dirname(bin);
    const options = { homeDir, clock, bin, args: ["--conditions=source", script], nodeDir };
    const config = join(homeDir, ".claude", "settings.json");
    await mkdir(dirname(config));
    for (const mode of ["check", "install"] as const) {
      expect((await reconcileAgentFiles(options, mode))[0]).toMatchObject({ state: "error", reason: expect.stringContaining("cli.ts") });
      expect(await readdir(dirname(config))).not.toContain("settings.json");
    }
    await writeFile(script, "");
    await reconcileAgentFiles(options, "install");
    const command = JSON.parse(await readFile(config, "utf8")).hooks.Stop[0].hooks[0].command;
    expect(command).toBe([shellWord(await realpath(bin)), "--conditions=source", shellWord(script), "hook", "claude-code"].join(" "));
    expect(ownsHookCommand(command, hookPlatform)).toBe(true);
    expect(ownsHookCommand(command + "; echo mine", process.platform)).toBe(false);
    const run = (env: Record<string, string>) => execFileSync("/bin/sh", ["-c", command], { env, encoding: "utf8" });
    expect(run({})).toBe([...options.args, "hook", "claude-code", "", ""].join("\n"));
    expect(run({ COVE_NODE_DIR: homeDir })).toBe([...options.args, "hook", "claude-code", homeDir, ""].join("\n"));
    expect((await reconcileAgentFiles(options, "install"))[0]?.state).toBe("ok");
    await chmod(bin, 0o644);
    expect((await reconcileAgentFiles(options, "check"))[0]?.state).toBe("error");
    await reconcileAgentFiles(options, "uninstall");
    expect(await readFile(config, "utf8")).not.toContain("hook claude-code");
  }),
);

test.skipIf(!posixHost)("reconciliation changes the hook socket independently of the command and the trust hash", () =>
  withHome(async (homeDir) => {
    const codexHome = join(homeDir, ".codex");
    await mkdir(codexHome);
    const options = { homeDir, clock, bin: await executable(homeDir, "bin") };
    const link = join(homeDir, ".cove", "hook.sock");
    const custom = join(homeDir, ".cove-test", "node");
    const run = async (mode: "check" | "install" | "uninstall", nodeDir?: string) =>
      (await reconcileAgentFiles({ ...options, nodeDir }, mode)).find((f) => f.agent === "codex" && f.kind === "hooks")?.state;
    await mkdir(dirname(link));
    await chmod(dirname(link), 0o755);
    expect(await run("install", custom)).toBe("repaired");
    if (posixHost) expect((await stat(dirname(link))).mode & 0o777).toBe(0o700);
    expect(await readlink(link)).toBe(join(custom, "cli.sock"));
    const config = join(codexHome, "hooks.json");
    const trust = join(codexHome, "config.toml");
    const before = [(await stat(config)).ino, (await stat(trust)).ino];
    expect(await run("check", custom)).toBe("ok");
    const moved = join(homeDir, "moved ' $ node");
    expect(await run("check", moved)).toBe("needs_repair");
    expect(await readlink(link)).toBe(join(custom, "cli.sock"));
    expect(await run("install", moved)).toBe("repaired");
    expect(await readlink(link)).toBe(join(moved, "cli.sock"));
    expect(await run("install", moved)).toBe("ok");
    expect(await run("install")).toBe("repaired");
    expect(await readdir(dirname(link))).not.toContain("hook.sock");
    expect([(await stat(config)).ino, (await stat(trust)).ino]).toEqual(before);
    expect(await run("install", custom)).toBe("repaired");
    expect(await run("uninstall")).toBe("repaired");
    expect(await readdir(dirname(link))).not.toContain("hook.sock");
    await writeFile(link, "user data");
    expect(await run("install", moved)).toBe("error");
    await run("uninstall");
    expect(await readFile(link, "utf8")).toBe("user data");
  }),
);

test("trust follows only exact installed slots, preserves foreign and disabled entries and is removed by hash", () =>
  withHome(async (homeDir) => {
    const codexHome = join(homeDir, "custom.dir");
    await mkdir(codexHome);
    const hooks = join(codexHome, "hooks.json");
    const toml = join(codexHome, "config.toml");
    const slots = `[hooks.state.${JSON.stringify(`${hooks}:stop:0:0`)}]\ntrusted_hash = "keep"\n\n[hooks.state.${JSON.stringify(`${hooks}:stop:1:0`)}]\nenabled = false\n`;
    const base = `# settings\n${slots}`;
    await writeFile(toml, base + 'trusted_hash = "old" # managed\n');
    const managed = {
      type: "command",
      command: process.platform === "win32" ? commandWord("C:\\old\\cove.exe", process.platform) + " hook codex" : guarded("/old/cove hook codex"),
      timeout: 5,
    };
    await writeFile(hooks, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }, { hooks: [managed] }] } }));
    const options = { homeDir, clock, codexHome, bin: await executable(homeDir, "bin") };
    const run = async (mode: "check" | "install" | "uninstall") => (await reconcileAgentFiles(options, mode)).find((f) => f.agent === "codex" && f.kind === "hooks");
    expect(await run("install")).toMatchObject({ state: "repaired" });
    const command = JSON.parse(await readFile(hooks, "utf8")).hooks.Stop[1].hooks[0].command;
    expect(command).toBe(commandWord(await realpath(options.bin), process.platform) + " hook codex");
    const value = createHash("sha256")
      .update(`{"event_name":"stop","hooks":[{"async":false,"command":${JSON.stringify(command)},"timeout":5,"type":"command"}]}`)
      .digest("hex");
    const text = await readFile(toml, "utf8");
    expect(text).toContain(base + `trusted_hash = "sha256:${value}" # managed`);
    expect(text.match(/sha256:/g)).toHaveLength(REQUIRED_HOOKS.length);
    expect(await run("check")).toMatchObject({ state: "ok" });
    await writeFile(toml, text.replace(value, "different"));
    expect(await run("check")).toMatchObject({ state: "needs_repair" });
    expect(await run("uninstall")).toMatchObject({ state: "repaired" });
    expect(await readFile(toml, "utf8")).toContain(base + 'trusted_hash = "sha256:different"');
    expect(await readFile(toml, "utf8")).not.toContain("session_start");
    await writeFile(toml, "[broken");
    expect(await run("install")).toMatchObject({ state: "needs_trust", manual_trust: true });
    expect(await readFile(toml, "utf8")).toBe("[broken");
  }));
