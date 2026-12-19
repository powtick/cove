// Validates macOS launchd and Linux systemd deployment templates and shell scripts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { parseNodeArgs, runNodeCommand } from "../../src/node/cli.js";
import { ensureHcLaunchAgent, manageNodeService } from "../../src/platform/node-service.js";
import { createBunCommandRunner } from "../../src/platform/process.js";
import { HC_LAUNCHD_LABEL, MIN_HC_VERSION } from "../../src/shared/constants.js";
import { posixHost } from "../support/platform.js";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const SERVICE_HOME_READER = join(REPO_ROOT, "deploy/registered-codex-home.py");
const STUB = join(import.meta.dir, "deploy-bin/cove");

function serviceFixture(platform: string, sandbox: string) {
  const homeDir = mkdtempSync(join(sandbox, "home-"));
  const bin = join(homeDir, ".cove", "bin", "cove");
  const nodeDir = join(homeDir, "node");
  const calls = join(homeDir, "calls");
  mkdirSync(join(homeDir, ".cove"));
  symlinkSync(dirname(STUB), dirname(bin));
  const registered = join(homeDir, 'Codex "local" \\ 50% $x __HOME__ & <work>');
  const path = `${join(sandbox, "tools")}:/usr/bin:/bin`;
  const env = { HOME: sandbox, PATH: path, COVE_SERVICE_PATH: path, CALLS: calls, CODEX_HOME: registered, HC_VERSION: MIN_HC_VERSION };
  const run = createBunCommandRunner();
  const runner = { exec: (program: string, args: readonly string[]) => run.exec(program, args, { env }) };
  const mac = platform === "darwin";
  const service = mac ? join(homeDir, "Library/LaunchAgents/com.cove.node.plist") : join(homeDir, ".config/systemd/user/cove-node.service");
  return { homeDir, nodeDir, bin, calls, registered, env, runner, mac, service };
}

describe.skipIf(!posixHost)("deploy service templates and scripts", () => {
  // Share only the shell's temporary HOME (including macOS Python caches). Each --home is independent.
  let sandbox: string;
  beforeAll(() => {
    sandbox = mkdtempSync(join(tmpdir(), "cove-service-test-"));
    const tools = join(sandbox, "tools");
    mkdirSync(tools);
    // Reuse one executable: the first exec of each freshly written stub is slow on macOS.
    accessSync(STUB, constants.X_OK);
    for (const tool of ["hc", "launchctl", "systemctl"]) symlinkSync(STUB, join(tools, tool));
    if (process.platform !== "darwin") symlinkSync(STUB, join(tools, "plutil"));
  });
  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  test("service accepts --node-dir in either order and otherwise uses the configured directory", () => {
    const defaults = { homeDir: "/home/test", nodeDir: "/env/node" };
    const dir = "/custom node";
    for (const mode of ["install", "uninstall"]) {
      const service = ["service", mode];
      expect(parseNodeArgs(service, defaults)).toMatchObject({ ok: true, command: { mode, nodeDir: defaults.nodeDir, noStart: false } });
      expect(parseNodeArgs([...service, "--node-dir", dir], defaults)).toMatchObject({ ok: true, command: { mode, nodeDir: dir, noStart: false } });
      for (const flags of [["--node-dir"], ["--node-dir", ""], ["--node-dir", "--no-start"], ["--node-dir", dir, "--unknown"], ["--node-dir", dir, "--node-dir", dir]]) {
        expect(parseNodeArgs([...service, ...flags], defaults)).toMatchObject({ ok: false, error: expect.stringContaining("--node-dir") });
      }
    }
    for (const flags of [
      ["--node-dir", dir, "--no-start"],
      ["--no-start", "--node-dir", dir],
    ]) {
      expect(parseNodeArgs(["service", "install", ...flags], defaults)).toMatchObject({ ok: true, command: { nodeDir: dir, noStart: true } });
      expect(parseNodeArgs(["service", "uninstall", ...flags], defaults).ok).toBe(false);
    }
  });

  test.each(["darwin", "linux"])("install registers the selected node directory and Codex home on %s", async (platform) => {
    const { homeDir, nodeDir, bin, calls, registered, runner, mac, service } = serviceFixture(platform, sandbox);
    const selected = join(homeDir, "node data");
    const physical = realpathSync(bin);
    if (platform === process.platform) {
      let stdout = "";
      let stderr = "";
      const code = await runNodeCommand(
        ["service", "install", "--no-start", "--node-dir", selected],
        { homeDir, nodeDir },
        {
          selfBin: bin,
          nodeVersion: "test",
          runner,
          writeOut: (text) => {
            stdout += text;
          },
          writeErr: (text) => {
            stderr += text;
          },
        },
      );
      expect(code, stderr).toBe(0);
      expect(stdout).toContain("not started");
    } else {
      const result = await runner.exec("bash", [join(REPO_ROOT, "deploy", platform === "darwin" ? "macos" : "linux", "install.sh"), "--no-start", "--node-dir", selected, "--home", homeDir]);
      expect(result.exitCode, result.stderr).toBe(0);
    }
    expect(readFileSync(calls, "utf8").trimEnd().split("\n")).toEqual([registered, "node", "agent-files", "install", "--home", homeDir, "--bin", physical]);
    expect(existsSync(join(dirname(service), HC_LAUNCHD_LABEL + ".plist"))).toBe(mac);
    expect(existsSync(calls + ".launchctl")).toBe(false);
    expect(readFileSync(service, "utf8")).toContain(selected);
    if (mac) expect(readFileSync(service, "utf8")).toMatch(/<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
    expect(existsSync(nodeDir)).toBe(false);
    expect(execFileSync("python3", [SERVICE_HOME_READER, mac ? "launchd" : "systemd", service, homeDir], { encoding: "utf8" }).trimEnd()).toBe(registered);
    if (platform === process.platform) {
      const output: string[] = [];
      const deps = { selfBin: bin, nodeVersion: "test", runner, writeOut: (text: string) => output.push(text), writeErr: () => undefined };
      expect(await runNodeCommand(["service", "uninstall", "--no-start"], { homeDir, nodeDir }, deps)).toBe(2);
      expect(await runNodeCommand(["service", "uninstall", "--node-dir", selected], { homeDir, nodeDir }, deps)).toBe(0);
      expect(output.join("")).toContain(`kept data in ${selected}`);
      expect(existsSync(selected)).toBe(true);
      expect(existsSync(service)).toBe(false);
      expect(existsSync(join(dirname(service), HC_LAUNCHD_LABEL + ".plist"))).toBe(false);
    }
  });

  test.each(["darwin", "linux"])("uninstall reconciles the service's Codex home on %s", async (platform) => {
    const { homeDir, env, runner, calls, mac, service } = serviceFixture(platform, sandbox);
    const registered = join(homeDir, "registered home");
    mkdirSync(dirname(service), { recursive: true });
    writeFileSync(
      service,
      mac
        ? `<plist version="1.0"><dict><key>EnvironmentVariables</key><dict><key>CODEX_HOME</key><string>${registered}</string></dict></dict></plist>`
        : `[Service]\nEnvironment="CODEX_HOME=${registered}"\n`,
    );
    env.CODEX_HOME = join(homeDir, "current-shell");
    const result = await runner.exec("bash", [join(REPO_ROOT, "deploy", mac ? "macos" : "linux", "uninstall.sh"), "--home", homeDir]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(existsSync(service)).toBe(false);
    expect(readFileSync(calls, "utf8").trimEnd().split("\n")).toEqual([registered, "node", "agent-files", "uninstall", "--home", homeDir]);
  });

  test.each(["launchd", "systemd"])("a missing service or Codex home falls back to the user directory on %s", (kind) => {
    const homeDir = mkdtempSync(join(sandbox, "home-"));
    const missing = join(homeDir, "missing");
    const service = join(homeDir, "service");
    writeFileSync(service, kind === "launchd" ? '<plist version="1.0"><dict/></plist>' : '[Service]\nEnvironment="HOME=elsewhere"\n');
    // The fallback lives in the reader's CLI. Run that entry point twice in one interpreter.
    const readBoth = `
import runpy, sys
reader, kind, home, *services = sys.argv[1:]
for service in services:
    sys.argv = [reader, kind, service, home]
    print(service)
    runpy.run_path(reader, run_name="__main__")
`;
    const output = execFileSync("python3", ["-c", readBoth, SERVICE_HOME_READER, kind, homeDir, missing, service], { encoding: "utf8" });
    const fallback = join(homeDir, ".codex");
    expect(output.trimEnd().split("\n")).toEqual([missing, fallback, service, fallback]);
    expect(existsSync(missing)).toBe(false);
  });

  test("the hc plist template keeps the ownership marker used for upgrades and removal", () => {
    const template = join(REPO_ROOT, "deploy/macos", `${HC_LAUNCHD_LABEL}.plist.template`);
    expect(readFileSync(template, "utf8")).toContain("<!-- Managed by Cove: hc LaunchAgent -->");
  });

  test("hc plist renders the foreground service in Aqua with literal paths", () => {
    const script = `
import json, plistlib, runpy, sys
from pathlib import Path
render = runpy.run_path(sys.argv[1])["render"]
plist = render(Path(sys.argv[2]).read_text(), json.load(sys.stdin))
print(json.dumps(plistlib.loads(plist.encode())))
`;
    const dir = join(REPO_ROOT, "deploy/macos");
    const values = { LABEL: HC_LAUNCHD_LABEL, HC_BIN: '/a b/te"st<&>/__PATH__/hc', HOME: "/user & name", PATH: "/user & name/.local/bin:/bin" };
    const out = execFileSync("python3", ["-c", script, join(dir, "launch_agents.py"), join(dir, HC_LAUNCHD_LABEL + ".plist.template")], { encoding: "utf8", input: JSON.stringify(values) });
    expect(JSON.parse(out)).toEqual({
      Label: HC_LAUNCHD_LABEL,
      ProgramArguments: [values.HC_BIN, "serve"],
      LimitLoadToSessionType: "Aqua",
      RunAtLoad: true,
      KeepAlive: { SuccessfulExit: false },
      AbandonProcessGroup: true,
      ProcessType: "Interactive",
      WorkingDirectory: values.HOME,
      EnvironmentVariables: { HC_LAUNCHD_DIRECT: "1", HOME: values.HOME, PATH: values.PATH },
    });
  });

  test("a missing hc fails registration on binary upgrades but does not block installation", async () => {
    const { homeDir, env, runner, calls, service } = serviceFixture("darwin", sandbox);
    const python = execFileSync("python3", ["-c", "import sys\nprint(sys.executable)"], { encoding: "utf8" }).trimEnd();
    env.PATH = join(homeDir, "python-only");
    mkdirSync(env.PATH);
    symlinkSync(python, join(env.PATH, "python3"));
    const upgrade = await ensureHcLaunchAgent(homeDir, runner);
    expect(upgrade.stderr).toContain("hc not found");
    expect(upgrade.exitCode).not.toBe(0);
    const install = await runner.exec("python3", [join(REPO_ROOT, "deploy/macos/launch_agents.py"), "--home", homeDir, "--no-start"]);
    expect(install.stderr).toContain("hc not found");
    expect(install.exitCode).toBe(0);
    expect(existsSync(join(dirname(service), `${HC_LAUNCHD_LABEL}.plist`))).toBe(false);
    expect(existsSync(calls + ".launchctl")).toBe(false);
  });

  test("binary-only upgrades register hc and reinstalls leave the live job alone", async () => {
    const { homeDir, bin, calls, nodeDir, runner, service } = serviceFixture("darwin", sandbox);
    const hc = join(dirname(service), HC_LAUNCHD_LABEL + ".plist");
    const domain = `gui/${process.getuid?.()}`;
    const target = domain + "/" + HC_LAUNCHD_LABEL;
    const options = { homeDir, bin, nodeDir, platform: "darwin", noStart: false };
    const upgraded = await ensureHcLaunchAgent(homeDir, runner);
    expect(upgraded.exitCode, upgraded.stderr).toBe(0);
    expect(readFileSync(hc, "utf8")).toContain(join(sandbox, "tools/hc"));
    expect(
      readFileSync(calls + ".launchctl", "utf8")
        .trim()
        .split("\n"),
    ).toEqual([`print ${target}`, `enable ${target}`, `bootstrap ${domain} ${hc}`]);
    expect(existsSync(service)).toBe(false);
    writeFileSync(calls + ".launchctl", "");
    const installed = await manageNodeService({ ...options, mode: "install" }, runner);
    expect(installed.exitCode, installed.stderr).toBe(0);
    const actions = readFileSync(calls + ".launchctl", "utf8").split("\n");
    expect(actions).toContain(`bootstrap ${domain} ${service}`);
    expect(actions.filter((s) => s.includes(HC_LAUNCHD_LABEL))).toEqual([`print ${target}`]);
    const other = join(dirname(hc), "dev.herdr.plist");
    writeFileSync(other, "untouched");
    const removed = await manageNodeService({ ...options, mode: "uninstall" }, runner);
    expect(removed.exitCode, removed.stderr).toBe(0);
    expect(readFileSync(calls + ".launchctl", "utf8")).toContain(`bootout ${target}\n`);
    expect(existsSync(hc)).toBe(false);
    expect(existsSync(service)).toBe(false);
    expect(existsSync(nodeDir)).toBe(true);
    expect(readFileSync(other, "utf8")).toBe("untouched");
  });

  test("a logged-out install writes both plists for the next login", async () => {
    const { homeDir, bin, calls, nodeDir, runner, service } = serviceFixture("darwin", sandbox);
    writeFileSync(calls + ".logged-out", "");
    const result = await manageNodeService({ homeDir, bin, nodeDir, platform: "darwin", mode: "install", noStart: false }, runner);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(existsSync(service)).toBe(true);
    expect(existsSync(join(dirname(service), HC_LAUNCHD_LABEL + ".plist"))).toBe(true);
    expect(readFileSync(calls + ".launchctl", "utf8").trim()).toBe(`print gui/${process.getuid?.()}`);
  });

  test("install and uninstall leave an unowned hc plist and job alone", async () => {
    const { homeDir, nodeDir, bin, calls, runner, service } = serviceFixture("darwin", sandbox);
    mkdirSync(dirname(service), { recursive: true });
    const path = join(dirname(service), HC_LAUNCHD_LABEL + ".plist");
    writeFileSync(path, "unmanaged");
    expect((await ensureHcLaunchAgent(homeDir, runner)).exitCode).toBe(0);
    const removed = await manageNodeService({ homeDir, bin, nodeDir, platform: "darwin", mode: "uninstall", noStart: false }, runner);
    expect(removed.exitCode, removed.stderr).toBe(0);
    expect(readFileSync(path, "utf8")).toBe("unmanaged");
    expect(readFileSync(calls + ".launchctl", "utf8")).not.toContain(HC_LAUNCHD_LABEL);
  });

  test("macOS launchd plist template keeps the node running and passes plutil -lint", () => {
    const templatePath = join(REPO_ROOT, "deploy/macos/com.cove.node.plist.template");
    const raw = readFileSync(templatePath, "utf8");
    expect(raw).toContain("<key>KeepAlive</key>");
    expect(raw).toContain("<key>PathState</key>");
    expect(raw).toContain("<key>__NODE_DIR__/identity.json</key>");
    expect(raw).not.toContain("AbandonProcessGroup");

    if (process.platform === "darwin") {
      const dir = mkdtempSync(join(tmpdir(), "cove-plist-test-"));
      try {
        const rendered = raw
          .replaceAll("__LABEL__", "com.cove.node.test")
          .replaceAll("__COVE_BIN__", "/usr/local/bin/cove")
          .replaceAll("__NODE_DIR__", "/tmp/cove-node")
          .replaceAll("__HOME__", "/tmp")
          .replaceAll("__LOG_DIR__", "/tmp/cove-node/logs")
          .replaceAll("__PATH__", "/usr/bin:/bin");
        const out = join(dir, "test.plist");
        writeFileSync(out, rendered, "utf8");
        const lint = execFileSync("plutil", ["-lint", out], { encoding: "utf8" });
        expect(lint).toContain("OK");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("Linux systemd unit template keeps the node running", () => {
    const unitPath = join(REPO_ROOT, "deploy/linux/cove-node.service.template");
    const raw = readFileSync(unitPath, "utf8");
    expect(raw).toContain("Restart=on-failure");
    expect(raw).toContain("ConditionPathExists=__NODE_DIR__/identity.json");
    expect(raw).toContain("WantedBy=default.target");
  });

  test("install and uninstall scripts are executable, ask about hc, and pass bash -n", () => {
    const scripts = ["deploy/macos/install.sh", "deploy/macos/uninstall.sh", "deploy/linux/install.sh", "deploy/linux/uninstall.sh", "deploy/check-hc.sh"];
    for (const rel of scripts) {
      const full = join(REPO_ROOT, rel);
      const mode = statSync(full).mode;
      expect(mode & 0o111).toBeGreaterThan(0);
      execFileSync("bash", ["-n", full], { stdio: "pipe" });
    }
    const hcCheck = readFileSync(join(REPO_ROOT, "deploy/check-hc.sh"), "utf8");
    expect(hcCheck).toContain("releases.herdr.dev/core/install.sh");
    expect(hcCheck).toContain("hc update");
    expect(hcCheck).toContain(MIN_HC_VERSION);
    for (const rel of ["deploy/macos/install.sh", "deploy/linux/install.sh"]) {
      expect(readFileSync(join(REPO_ROOT, rel), "utf8")).toContain('"$SCRIPT_DIR/check-hc.sh"');
    }
  });
});
