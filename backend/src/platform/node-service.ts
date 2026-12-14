// The downloaded binary registers the service through the same scripts shipped in deploy/.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import type { CommandResult, CommandRunner } from "./process.js";

const hcFiles = { [`${HC_LAUNCHD_LABEL}.plist.template`]: hcTemplate, "launch_agents.py": launchAgents };

async function withServiceFiles(files: Record<string, string>, run: (paths: { serviceDir: string; root: string }) => Promise<CommandResult>) {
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

export async function manageNodeService(options: { platform: string; mode: "install" | "uninstall"; homeDir: string; bin: string; nodeDir: string; noStart: boolean }, runner: CommandRunner) {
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

/** Reconciles only Cove's hc LaunchAgent on binary upgrades and leaves a loaded job running. */
export function ensureHcLaunchAgent(homeDir: string, runner: CommandRunner) {
  return withServiceFiles(hcFiles, ({ serviceDir }) => runner.exec("python3", [join(serviceDir, "launch_agents.py"), "--home", homeDir, "--require-hc"]));
}

/** Stop only a user service whose main PID is this node. The definition remains for reinstall and agent-file cleanup. */
export async function stopManagedNodeService(host: { platform: string; pid: number; uid: number | undefined }, runner: CommandRunner): Promise<boolean> {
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
