// Windows node service: a per-user logon Task Scheduler task running a PowerShell service script.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manageNodeService, renderWindowsServiceScript, renderWindowsTaskXml, stopManagedNodeService, windowsServiceScriptPath, windowsTaskName } from "../../src/platform/node-service.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";

const dirs: string[] = [];
const identity = { exitCode: 0, stdout: "S-1-5-21-1-2-3-1000\r\n", stderr: "" };

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-win-service-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("the task definition triggers at logon, restarts on failure and runs the hidden PowerShell script", () => {
  const xml = renderWindowsTaskXml("C:\\Users\\me & co\\node\\service.ps1", "PC\\me & co");
  expect(xml).toContain("<LogonTrigger><Enabled>true</Enabled><UserId>PC\\me &amp; co</UserId></LogonTrigger>");
  expect(xml).toContain("<RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>");
  expect(xml).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
  expect(xml).toContain("<Command>C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe</Command>");
  expect(renderWindowsTaskXml("C:\\s.ps1", "me", "D:\\Win\\powershell.exe")).toContain("<Command>D:\\Win\\powershell.exe</Command>");
  expect(xml).toContain("&quot;C:\\Users\\me &amp; co\\node\\service.ps1&quot;");
  expect(xml).toContain("-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File");
  expect(xml).toContain("<UserId>PC\\me &amp; co</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>");
});

test("install reads SystemRoot for the task's PowerShell command", async () => {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "node");
  let xml = "";
  const runner: CommandRunner = {
    async exec(program, args) {
      if (program.endsWith("powershell.exe")) return identity;
      if (program === "schtasks.exe" && args[0] === "/Create") xml = readFileSync(args[4] ?? "").toString("utf16le");
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  await manageNodeService(
    {
      platform: "win32",
      mode: "install",
      homeDir,
      bin: join(homeDir, "cove.exe"),
      nodeDir,
      noStart: true,
      env: { Path: "C:\\Windows", SystemRoot: "D:\\Win", USERDOMAIN: "WORKGROUP", USERNAME: "me" },
    },
    runner,
  );
  expect(xml).toContain(`<UserId>${identity.stdout.trim()}</UserId>`);
  expect(xml).toContain("<Command>D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe</Command>");
});

test("the service script sets the node environment and runs this binary with the source prefix", () => {
  const script = renderWindowsServiceScript({
    bin: "C:\\Users\\me\\it's\\cove.exe",
    args: ["--conditions=source", "C:\\src\\cli.ts"],
    nodeDir: "C:\\Users\\me\\.cove\\node",
    homeDir: "C:\\Users\\me",
    codexHome: "C:\\Users\\me\\.codex",
  });
  expect(script).toContain("$env:COVE_NODE_BIN = 'C:\\Users\\me\\it''s\\cove.exe'");
  expect(script).toContain("$env:COVE_NODE_DIR = 'C:\\Users\\me\\.cove\\node'");
  expect(script).toContain("$env:COVE_NODE_LOG = 'C:\\Users\\me\\.cove\\node\\logs\\node.log'");
  expect(script).toContain("$env:CODEX_HOME = 'C:\\Users\\me\\.codex'");
  expect(script).toContain("$env:HOME = 'C:\\Users\\me'");
  expect(script).toContain("New-Item -ItemType Directory -Force -Path 'C:\\Users\\me\\.cove\\node\\logs' | Out-Null");
  expect(script.split("\r\n").slice(-6)).toEqual([
    "while ($true) {",
    `  & $env:ComSpec /d /s /v:off /c '"%COVE_NODE_BIN%" "--conditions=source" "C:\\src\\cli.ts" "node" "run" "--node-dir" "%COVE_NODE_DIR%" "--home" "%HOME%" >> "%COVE_NODE_LOG%" 2>&1'`,
    "  if ($LASTEXITCODE -eq 0) { exit $LASTEXITCODE }",
    "  Start-Sleep -Seconds 2",
    "}",
    "",
  ]);
  expect(script).not.toContain("*>>");
  expect(windowsServiceScriptPath("C:\\Users\\me\\node")).toBe("C:\\Users\\me\\node\\service.ps1");
});

test("the task name is stable for one node directory and differs between directories", () => {
  const name = windowsTaskName("C:\\Users\\Me\\Node\\");
  expect(name).toMatch(/^Cove Node [0-9a-f]{12}$/);
  expect(windowsTaskName("c:/users/me/node")).toBe(name);
  expect(windowsTaskName("C:\\Users\\Me\\Other")).not.toBe(name);
});

test("install writes the task and service script, aligns agent files and starts the task unless --no-start", async () => {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "node");
  const bin = join(homeDir, "cove.exe");
  const calls: string[][] = [];
  let taskXml = "";
  let taskXmlBytes: Buffer | undefined;
  const runner: CommandRunner = {
    async exec(program, args, options): Promise<CommandResult> {
      if (program.endsWith("powershell.exe")) return identity;
      calls.push([program, ...args]);
      if (program === "schtasks.exe" && args[0] === "/Create") {
        taskXmlBytes = readFileSync(args[4] ?? "");
        taskXml = new TextDecoder("utf-16le").decode(taskXmlBytes.subarray(2));
      }
      if (program === bin && args.includes("install")) {
        expect(options?.env?.COVE_NODE_DIR).toBe(nodeDir);
        expect(options?.env?.CODEX_HOME).toBe(join(homeDir, ".codex"));
      }
      return { exitCode: 0, stdout: "ok\n", stderr: "" };
    },
  };
  const options = { platform: "win32", mode: "install" as const, homeDir, bin, nodeDir, noStart: true, env: { Path: "C:\\Windows", CODEX_HOME: join(homeDir, ".codex") } };
  const installed = await manageNodeService(options, runner);
  expect(installed.exitCode, installed.stderr).toBe(0);
  expect(installed.stdout).toContain("installed task (not started)");
  const scriptPath = windowsServiceScriptPath(nodeDir);
  expect(existsSync(scriptPath)).toBe(true);
  expect(readFileSync(scriptPath, "utf8").startsWith("\ufeff")).toBe(true);
  expect(readFileSync(scriptPath, "utf8")).toContain(renderWindowsServiceScript({ bin, nodeDir, homeDir, codexHome: join(homeDir, ".codex") }).trimEnd());
  expect(taskXmlBytes?.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
  expect(taskXml).toContain(renderWindowsTaskXml(scriptPath, identity.stdout.trim()));
  expect(calls).toHaveLength(2);
  expect(calls[0]?.slice(0, 5)).toEqual(["schtasks.exe", "/Create", "/TN", windowsTaskName(nodeDir), "/XML"]);
  expect(calls[0]?.at(-1)).toBe("/F");
  expect(calls[1]).toEqual([bin, "node", "agent-files", "install", "--home", homeDir, "--bin", bin]);
  expect(calls.some((c) => c[1] === "/Run")).toBe(false);

  calls.length = 0;
  const started = await manageNodeService({ ...options, noStart: false }, runner);
  expect(started.exitCode).toBe(0);
  expect(started.stdout).toContain("installed and started task");
  expect(calls.at(-1)).toEqual(["schtasks.exe", "/Run", "/TN", windowsTaskName(nodeDir)]);
});

test("install reports a failed task creation and a failed agent-files pass as a warning", async () => {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "node");
  const runner: CommandRunner = {
    async exec(program) {
      if (program.endsWith("powershell.exe")) return identity;
      if (program === "schtasks.exe") return { exitCode: 1, stdout: "", stderr: "access denied" };
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  const failed = await manageNodeService({ platform: "win32", mode: "install", homeDir, bin: "C:\\cove.exe", nodeDir, noStart: true }, runner);
  expect(failed).toEqual({ exitCode: 1, stdout: "", stderr: "access denied" });

  const warning = await manageNodeService(
    {
      platform: "win32",
      mode: "install",
      homeDir,
      bin: "C:\\cove.exe",
      nodeDir,
      noStart: true,
    },
    {
      async exec(program) {
        if (program.endsWith("powershell.exe")) return identity;
        return program === "schtasks.exe" ? { exitCode: 0, stdout: "created\n", stderr: "" } : { exitCode: 1, stdout: "", stderr: "bad hooks\n" };
      },
    },
  );
  expect(warning.exitCode).toBe(0);
  expect(warning.stderr).toContain("Some agent files need attention");
});

test("uninstall stops and deletes the task, reads the installed Codex home back and removes the service script", async () => {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "node");
  const bin = join(homeDir, "cove.exe");
  mkdirSync(nodeDir, { recursive: true });
  const codexHome = "C:\\Users\\me\\custom ' codex";
  writeFileSync(windowsServiceScriptPath(nodeDir), `$env:CODEX_HOME = '${codexHome.replaceAll("'", "''")}'\r\n`);
  const calls: string[][] = [];
  const envs: (Record<string, string> | undefined)[] = [];
  const runner: CommandRunner = {
    async exec(program, args, options) {
      calls.push([program, ...args]);
      if (args.includes("uninstall")) envs.push(options?.env === undefined ? undefined : { ...options.env });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  const removed = await manageNodeService({ platform: "win32", mode: "uninstall", homeDir, bin, nodeDir, noStart: false, env: { Path: "C:\\Windows" } }, runner);
  expect(removed.exitCode, removed.stderr).toBe(0);
  expect(removed.stdout).toContain(`removed task ${windowsTaskName(nodeDir)} (kept data in ${nodeDir})`);
  expect(existsSync(windowsServiceScriptPath(nodeDir))).toBe(false);
  expect(calls).toEqual([
    ["schtasks.exe", "/Query", "/TN", windowsTaskName(nodeDir)],
    ["schtasks.exe", "/End", "/TN", windowsTaskName(nodeDir)],
    ["schtasks.exe", "/Delete", "/TN", windowsTaskName(nodeDir), "/F"],
    [bin, "node", "agent-files", "uninstall", "--home", homeDir],
  ]);
  expect(envs).toEqual([{ Path: "C:\\Windows", COVE_HOME: homeDir, COVE_NODE_DIR: nodeDir, CODEX_HOME: codexHome }]);

  // Uninstalling when no task is registered still removes Cove's agent files, using the passed Codex home.
  const missingCalls: string[][] = [];
  const missingEnvs: (Record<string, string> | undefined)[] = [];
  const customCodexHome = "C:\\Users\\me\\custom-codex";
  const missing = await manageNodeService(
    { platform: "win32", mode: "uninstall", homeDir, bin, nodeDir, noStart: false, codexHome: customCodexHome, env: { Path: "C:\\Windows" } },
    {
      async exec(program, args, options) {
        missingCalls.push([program, ...args]);
        if (args.includes("uninstall")) missingEnvs.push(options?.env === undefined ? undefined : { ...options.env });
        return { exitCode: program === "schtasks.exe" ? 1 : 0, stdout: "", stderr: "" };
      },
    },
  );
  expect(missing.exitCode).toBe(0);
  expect(missing.stdout).toContain(`task ${windowsTaskName(nodeDir)} not registered`);
  expect(missingCalls.map((c) => [c[0], c[1]])).toEqual([
    ["schtasks.exe", "/Query"],
    [bin, "node"],
  ]);
  expect(missingEnvs).toEqual([{ Path: "C:\\Windows", COVE_HOME: homeDir, COVE_NODE_DIR: nodeDir, CODEX_HOME: customCodexHome }]);
});

test("a managed Windows node disables only its own task when removed", async () => {
  const calls: string[][] = [];
  const missingName = windowsTaskName("C:\\missing");
  const runner: CommandRunner = {
    async exec(program, args) {
      calls.push([program, ...args]);
      return { exitCode: args.includes(missingName) ? 1 : 0, stdout: "", stderr: "" };
    },
  };
  const nodeDir = "C:\\Users\\me\\.cove\\node";
  expect(await stopManagedNodeService({ platform: "win32", pid: 42, uid: undefined }, runner)).toBe(false);
  expect(calls).toEqual([]);
  expect(await stopManagedNodeService({ platform: "win32", pid: 42, uid: undefined, nodeDir: "C:\\missing" }, runner)).toBe(false);
  calls.length = 0;
  expect(await stopManagedNodeService({ platform: "win32", pid: 42, uid: undefined, nodeDir }, runner)).toBe(true);
  expect(calls).toEqual([
    ["schtasks.exe", "/Query", "/TN", windowsTaskName(nodeDir)],
    ["schtasks.exe", "/Change", "/TN", windowsTaskName(nodeDir), "/DISABLE"],
  ]);
});

test.each(["cove.exe", "cove-0.1.0.exe", "wrapper", "hc", "other directory", "gone", "stopped"])("service reinstall checks the exact node command before targeting a PID (%s)", async (kind) => {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "my node");
  const bin = join(homeDir, "cove.exe");
  mkdirSync(nodeDir);
  const time = "2026-12-20T00:00:00.000Z";
  writeFileSync(join(nodeDir, "run.json"), JSON.stringify({ format: 1, pid: 248, started_at: time, ...(kind === "stopped" ? { stopped_at: time } : {}) }));
  const calls: string[][] = [];
  const name = kind === "hc" ? "hc.exe" : kind === "cove-0.1.0.exe" ? kind : "cove.exe";
  const command = kind === "wrapper" ? "exec --env-file x -- agent" : `"node" "run" "--node-dir" "${kind === "other directory" ? homeDir : nodeDir}" "--home" "${homeDir}"`;
  const runner: CommandRunner = {
    async exec(program, args) {
      if (args.at(-1)?.includes("WindowsIdentity")) return identity;
      calls.push([program, ...args]);
      if (program.endsWith("powershell.exe")) {
        expect(args.at(-1)).toContain("ProcessId=248");
        return { exitCode: 0, stderr: "", stdout: kind === "gone" ? "" : JSON.stringify({ Name: name, CommandLine: `"${join(homeDir, name)}" ${command}` }) };
      }
      return { exitCode: 0, stderr: "", stdout: "" };
    },
  };
  const result = await manageNodeService({ platform: "win32", mode: "install", homeDir, bin, nodeDir, noStart: false }, runner);
  expect(result.exitCode).toBe(0);
  const restart = kind === "cove.exe";
  expect(calls.filter((call) => call[0] === "taskkill.exe" || call[1] === "/Run")).toEqual([
    restart ? ["taskkill.exe", "/PID", "248", "/F"] : ["schtasks.exe", "/Run", "/TN", windowsTaskName(nodeDir)],
  ]);
  if (kind === "stopped") expect(calls).toHaveLength(3);
});

test("uninstall stops the matching node if ending its task only stopped the PowerShell loop", async () => {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "node");
  const bin = join(homeDir, "cove.exe");
  mkdirSync(nodeDir);
  writeFileSync(join(nodeDir, "run.json"), JSON.stringify({ format: 1, pid: 140, started_at: "2026-12-20T00:00:00.000Z" }));
  const calls: string[][] = [];
  await manageNodeService(
    { platform: "win32", mode: "uninstall", homeDir, nodeDir, bin, noStart: false },
    {
      async exec(program, args) {
        calls.push([program, ...args]);
        const processInfo = { Name: "cove.exe", CommandLine: `"${bin}" "node" "run" "--node-dir" "${nodeDir}"` };
        return { exitCode: 0, stdout: program.endsWith("powershell.exe") ? JSON.stringify(processInfo) : "", stderr: "" };
      },
    },
  );
  expect(calls.filter(([program]) => program === "taskkill.exe")).toEqual([["taskkill.exe", "/PID", "140", "/F"]]);
});
