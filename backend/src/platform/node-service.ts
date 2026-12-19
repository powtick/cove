// The downloaded binary registers the service through the same scripts shipped in deploy/ on macOS and
// Linux, and through a per-user logon Task Scheduler task on Windows.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import * as z from "zod";
import checkHc from "../../../deploy/check-hc.sh" with { type: "text" };
import linuxTemplate from "../../../deploy/linux/cove-node.service.template" with { type: "text" };
import linuxInstall from "../../../deploy/linux/install.sh" with { type: "text" };
import linuxUninstall from "../../../deploy/linux/uninstall.sh" with { type: "text" };
import hcTemplate from "../../../deploy/macos/com.cove.hc.plist.template" with { type: "text" };
import macTemplate from "../../../deploy/macos/com.cove.node.plist.template" with { type: "text" };
import macInstall from "../../../deploy/macos/install.sh" with { type: "text" };
import launchAgents from "../../../deploy/macos/launch_agents.py" with { type: "text" };
import macUninstall from "../../../deploy/macos/uninstall.sh" with { type: "text" };
import registeredHome from "../../../deploy/registered-codex-home.py" with { type: "text" };
import { HC_LAUNCHD_LABEL } from "../shared/constants.js";
import { envValue } from "../shared/env.js";
import { readJsonFile, removeIfExists } from "../shared/json-file.js";
import { joinPathFor } from "../shared/path-forms.js";
import { WINDOWS_BINARY } from "../shared/release-path.js";
import { NodeRunSchema } from "../shared/schemas/node.js";
import { windowsCommandWords } from "../shared/shell-word.js";
import type { CommandResult, CommandRunner } from "./process.js";

const hcFiles = { [`${HC_LAUNCHD_LABEL}.plist.template`]: hcTemplate, "launch_agents.py": launchAgents };

export interface ManageNodeServiceOptions {
  readonly platform: string;
  readonly mode: "install" | "uninstall";
  readonly homeDir: string;
  readonly bin: string;
  readonly nodeDir: string;
  readonly noStart: boolean;
  /** Extra prefix arguments when running from source (Windows task script). */
  readonly args?: readonly string[];
  /** The installer's environment, used for the Windows agent-files pass and service script. */
  readonly env?: Readonly<Record<string, string>>;
  readonly codexHome?: string;
}

async function withServiceFiles(files: Record<string, string | Uint8Array>, run: (paths: { serviceDir: string; root: string }) => Promise<CommandResult>) {
  const root = await mkdtemp(join(tmpdir(), "cove-service-"));
  try {
    const serviceDir = join(root, "service");
    await mkdir(serviceDir);
    await Promise.all(Object.entries(files).map(([name, contents]) => writeFile(join(serviceDir, name), contents)));
    return await run({ serviceDir, root });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function manageNodeService(options: ManageNodeServiceOptions, runner: CommandRunner) {
  if (options.platform === "win32") return manageWindowsNodeService(options, runner);
  const mac = options.platform === "darwin";
  if (!mac && options.platform !== "linux") return { exitCode: 2, stdout: "", stderr: "cove node: unsupported service platform\n" };
  const files: Record<string, string> =
    options.mode === "uninstall"
      ? { "uninstall.sh": mac ? macUninstall : linuxUninstall }
      : { "install.sh": mac ? macInstall : linuxInstall, "check-hc.sh": checkHc, ...(mac ? { "com.cove.node.plist.template": macTemplate } : { "cove-node.service.template": linuxTemplate }) };
  if (mac) Object.assign(files, hcFiles);
  return withServiceFiles(files, async ({ serviceDir, root }) => {
    if (options.mode === "uninstall") await writeFile(join(root, "registered-codex-home.py"), registeredHome);
    return runner.exec("bash", [join(serviceDir, `${options.mode}.sh`), "--home", options.homeDir, "--bin", options.bin, "--node-dir", options.nodeDir, ...(options.noStart ? ["--no-start"] : [])]);
  });
}

// ------------------------------------------------------------------ Windows: per-user logon task

/** Stable Task Scheduler name for one node directory. */
export function windowsTaskName(nodeDir: string): string {
  const normalized = win32
    .normalize(nodeDir)
    .replace(/[\\/]+$/, "")
    .toLowerCase();
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return `Cove Node ${digest}`;
}

export function windowsServiceScriptPath(nodeDir: string): string {
  return joinPathFor("win32", nodeDir, "service.ps1");
}

function psLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function cmdArg(value: string): string {
  return `"${value}"`;
}

/**
 * The PowerShell script the logon task runs: sets the service environment and runs `cove node run`.
 * The node runs under cmd.exe so its stdout and stderr append to node.log byte for byte: PowerShell 5.1
 * turns a native command's redirected stderr into error records and stops the script. Paths reach cmd
 * through environment variables, which cmd expands once, so a path with `%`, `&` or `'` stays literal.
 * The loop restarts the node after any non-zero exit, as launchd and systemd do; a clean exit 0 ends it.
 */
export function renderWindowsServiceScript(input: { readonly bin: string; readonly args?: readonly string[]; readonly nodeDir: string; readonly homeDir: string; readonly codexHome: string }): string {
  const logsDir = joinPathFor("win32", input.nodeDir, "logs");
  const logPath = joinPathFor("win32", logsDir, "node.log");
  const command = ['"%COVE_NODE_BIN%"', ...(input.args ?? []).map(cmdArg), '"node"', '"run"', '"--node-dir"', '"%COVE_NODE_DIR%"', '"--home"', '"%HOME%"', ">>", '"%COVE_NODE_LOG%"', "2>&1"].join(" ");
  return [
    "$ErrorActionPreference = 'Stop'",
    `$env:COVE_NODE_BIN = ${psLiteral(input.bin)}`,
    `$env:COVE_NODE_DIR = ${psLiteral(input.nodeDir)}`,
    `$env:COVE_NODE_LOG = ${psLiteral(logPath)}`,
    `$env:CODEX_HOME = ${psLiteral(input.codexHome)}`,
    `$env:HOME = ${psLiteral(input.homeDir)}`,
    `New-Item -ItemType Directory -Force -Path ${psLiteral(logsDir)} | Out-Null`,
    "while ($true) {",
    `  & $env:ComSpec /d /s /v:off /c ${psLiteral(command)}`,
    "  if ($LASTEXITCODE -eq 0) { exit $LASTEXITCODE }",
    "  Start-Sleep -Seconds 2",
    "}",
    "",
  ].join("\r\n");
}

function xmlEscape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

/** Task definition: logon trigger for the registering user, restart on failure, no time limit. */
export function renderWindowsTaskXml(scriptPath: string, user: string, powershellPath = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"): string {
  const userId = `<UserId>${xmlEscape(user)}</UserId>`;
  const argumentsText = `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${scriptPath}"`;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo><Description>Cove node</Description></RegistrationInfo>",
    `  <Triggers><LogonTrigger><Enabled>true</Enabled>${userId}</LogonTrigger></Triggers>`,
    `  <Principals><Principal id="Author">${userId}<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>`,
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Enabled>true</Enabled>",
    "    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>",
    "  </Settings>",
    `  <Actions Context="Author"><Exec><Command>${xmlEscape(powershellPath)}</Command><Arguments>${xmlEscape(argumentsText)}</Arguments></Exec></Actions>`,
    "</Task>",
    "",
  ].join("\r\n");
}

function serviceEnv(options: ManageNodeServiceOptions, codexHome: string): Readonly<Record<string, string>> | undefined {
  if (options.env === undefined) return undefined;
  return { ...options.env, COVE_HOME: options.homeDir, COVE_NODE_DIR: options.nodeDir, CODEX_HOME: codexHome };
}

async function installedCodexHome(options: ManageNodeServiceOptions): Promise<string> {
  const script = await readFile(windowsServiceScriptPath(options.nodeDir), "utf8").catch(() => undefined);
  const prefix = "$env:CODEX_HOME = '";
  const line = script
    ?.split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix) && entry.endsWith("'"));
  const found = line === undefined ? undefined : line.slice(prefix.length, -1);
  if (found !== undefined) return found.replaceAll("''", "'");
  return options.codexHome ?? joinPathFor("win32", options.homeDir, ".codex");
}

async function uninstallWindowsNodeService(options: ManageNodeServiceOptions, runner: CommandRunner, taskName: string, scriptPath: string): Promise<CommandResult> {
  const codexHome = await installedCodexHome(options);
  const query = await runner.exec("schtasks.exe", ["/Query", "/TN", taskName]);
  const registered = query.exitCode === 0;
  if (registered) {
    await runner.exec("schtasks.exe", ["/End", "/TN", taskName]);
    const deleted = await runner.exec("schtasks.exe", ["/Delete", "/TN", taskName, "/F"]);
    if (deleted.exitCode !== 0) return deleted;
    // /End can leave the cmd child and node alive after stopping the PowerShell loop.
    const stopped = await stopRunningWindowsNode(options, runner);
    if (stopped && stopped.exitCode !== 0) return stopped;
  }
  await removeIfExists(scriptPath);
  const env = serviceEnv(options, codexHome);
  const reconcile = await runner.exec(options.bin, [...(options.args ?? []), "node", "agent-files", "uninstall", "--home", options.homeDir], env === undefined ? {} : { env });
  return {
    exitCode: reconcile.exitCode,
    stdout: `${reconcile.stdout}${registered ? `removed task ${taskName}` : `task ${taskName} not registered`} (kept data in ${options.nodeDir})\n`,
    stderr: reconcile.stderr,
  };
}

function windowsPowerShell(options: ManageNodeServiceOptions): string {
  const systemRoot = envValue(options.env ?? {}, "SystemRoot", "win32") ?? "C:\\Windows";
  return joinPathFor("win32", systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

const WindowsProcess = z.object({ Name: z.string(), CommandLine: z.string() });

/** A stale run record may now name a different process, including a live terminal wrapper. */
async function stopRunningWindowsNode(options: ManageNodeServiceOptions, runner: CommandRunner): Promise<CommandResult | undefined> {
  const record = await readJsonFile(join(options.nodeDir, "run.json"), NodeRunSchema);
  if (!record.ok || record.value.stopped_at) return undefined;
  const { pid } = record.value;
  const query = await runner.exec(windowsPowerShell(options), [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | Select-Object Name,CommandLine | ConvertTo-Json -Compress`,
  ]);
  if (query.exitCode !== 0 || !query.stdout.trim()) return undefined;
  let processInfo: unknown;
  try {
    processInfo = JSON.parse(query.stdout);
  } catch {
    return undefined;
  }
  const current = WindowsProcess.safeParse(processInfo);
  if (!current.success || current.data.Name.toLowerCase() !== WINDOWS_BINARY.installed) return undefined;
  const [bin, command, action, flag, dir] = windowsCommandWords(current.data.CommandLine) ?? [];
  if (!bin || command !== "node" || action !== "run" || flag !== "--node-dir" || !dir) return undefined;
  if (win32.normalize(bin).toLowerCase() !== win32.normalize(options.bin).toLowerCase()) return undefined;
  if (windowsTaskName(dir) !== windowsTaskName(options.nodeDir)) return undefined;
  return runner.exec("taskkill.exe", ["/PID", String(pid), "/F"]);
}

async function manageWindowsNodeService(options: ManageNodeServiceOptions, runner: CommandRunner): Promise<CommandResult> {
  const taskName = windowsTaskName(options.nodeDir);
  const scriptPath = windowsServiceScriptPath(options.nodeDir);
  if (options.mode === "uninstall") return uninstallWindowsNodeService(options, runner, taskName, scriptPath);

  const codexHome = options.codexHome ?? joinPathFor("win32", options.homeDir, ".codex");
  await mkdir(options.nodeDir, { recursive: true, mode: 0o700 });
  await writeFile(
    scriptPath,
    "\ufeff" + renderWindowsServiceScript({ bin: options.bin, ...(options.args === undefined ? {} : { args: options.args }), nodeDir: options.nodeDir, homeDir: options.homeDir, codexHome }),
    "utf8",
  );
  const powershellPath = windowsPowerShell(options);
  // A trigger for all users requires elevation. USERDOMAIN can be a workgroup, so use the token SID.
  const identity = await runner.exec(powershellPath, ["-NoProfile", "-NonInteractive", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"]);
  if (identity.exitCode !== 0) return identity;
  const sid = identity.stdout.trim();
  if (!/^S-1-\d+(?:-\d+)+$/.test(sid)) return { exitCode: 1, stdout: "", stderr: "Could not identify the Windows user for the logon task.\n" };
  const taskXml = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(renderWindowsTaskXml(scriptPath, sid, powershellPath), "utf16le")]);
  const created = await withServiceFiles({ "task.xml": taskXml }, ({ serviceDir }) => runner.exec("schtasks.exe", ["/Create", "/TN", taskName, "/XML", join(serviceDir, "task.xml"), "/F"]));
  if (created.exitCode !== 0) return created;

  const env = serviceEnv(options, codexHome);
  const reconcile = await runner.exec(options.bin, [...(options.args ?? []), "node", "agent-files", "install", "--home", options.homeDir, "--bin", options.bin], env === undefined ? {} : { env });
  const warning = reconcile.exitCode === 0 ? "" : "cove: Some agent files need attention. Run cove doctor for details.\n";
  if (options.noStart) {
    return { exitCode: 0, stdout: `${created.stdout}installed task (not started): ${taskName}\n`, stderr: `${created.stderr}${warning}` };
  }
  // /Create /F leaves a running task's restart loop alive. Let it relaunch just this node.
  const started = (await stopRunningWindowsNode(options, runner)) ?? (await runner.exec("schtasks.exe", ["/Run", "/TN", taskName]));
  if (started.exitCode !== 0) return { ...started, stderr: `${created.stderr}${warning}${started.stderr}` };
  return { exitCode: 0, stdout: `${created.stdout}${started.stdout}installed and started task ${taskName}\n`, stderr: `${created.stderr}${warning}` };
}

/** Reconciles only Cove's hc LaunchAgent on binary upgrades and leaves a loaded job running. */
export function ensureHcLaunchAgent(homeDir: string, runner: CommandRunner) {
  return withServiceFiles(hcFiles, ({ serviceDir }) => runner.exec("python3", [join(serviceDir, "launch_agents.py"), "--home", homeDir, "--require-hc"]));
}

/** Stop only a user service whose main PID is this node. The definition remains for reinstall and agent-file cleanup. */
export async function stopManagedNodeService(host: { platform: string; pid: number; uid: number | undefined; nodeDir?: string }, runner: CommandRunner): Promise<boolean> {
  if (host.platform === "win32") {
    if (host.nodeDir === undefined) return false;
    const name = windowsTaskName(host.nodeDir);
    const query = await runner.exec("schtasks.exe", ["/Query", "/TN", name]);
    if (query.exitCode !== 0) return false;
    await serviceCommand(runner, "schtasks.exe", ["/Change", "/TN", name, "/DISABLE"]);
    return true;
  }
  if (host.platform === "darwin" && host.uid !== undefined) {
    const listing = await runner.exec("launchctl", ["list"]);
    const entry = listing.stdout
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find(([pid]) => pid === String(host.pid));
    const label = entry?.[2];
    if (listing.exitCode !== 0 || !label || label.includes("/")) return false;
    const target = `gui/${host.uid}/${label}`;
    await serviceCommand(runner, "launchctl", ["disable", target]);
    await serviceCommand(runner, "launchctl", ["bootout", target]);
    return true;
  }
  if (host.platform === "linux") {
    const services = await runner.exec("systemctl", ["--user", "show", "--property=Id,MainPID", "--", "*.service"]);
    const section = services.stdout.split(/\n\s*\n/).find((s) => s.split("\n").includes(`MainPID=${host.pid}`));
    const unit = section && /^Id=([^/\s]+\.service)$/m.exec(section)?.[1];
    if (services.exitCode !== 0 || !unit) return false;
    await serviceCommand(runner, "systemctl", ["--user", "--no-block", "disable", "--now", "--", unit]);
    return true;
  }
  return false;
}

async function serviceCommand(runner: CommandRunner, name: string, args: readonly string[]): Promise<void> {
  const result = await runner.exec(name, args);
  if (result.exitCode !== 0) throw new Error("could not stop the registered node service");
}
