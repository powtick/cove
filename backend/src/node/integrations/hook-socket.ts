// Global hook commands share one per-home destination for terminals without COVE_NODE_DIR.
// Unix keeps a symlink to cli.sock; Windows writes a pointer file naming the node directory.
import { mkdtemp, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ensureSecureDir } from "../../shared/json-file.js";
import { cliSocketPath, defaultNodeDirectory, encodeHookSocketPointer, hookSocketLink, hookSocketPointerPath, readHookSocketLink, readHookSocketPointer } from "../../shared/node-socket.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import type { ReconcileMode } from "./plan.js";

async function updateLink(home: string, nodeDir: string, mode: ReconcileMode, platform: NodeJS.Platform) {
  const link = hookSocketLink(home, platform);
  const current = readHookSocketLink(home, platform);
  const target = mode === "uninstall" || nodeDir === defaultNodeDirectory(home, platform) ? undefined : cliSocketPath(nodeDir, platform);
  if (current === target) return "ok";
  if (mode === "check") return "needs_repair";
  if (!target) {
    await unlink(link);
  } else if (!current) {
    await ensureSecureDir(dirname(link));
    await symlink(target, link);
  } else {
    // Switch directly between nodes without a window where a hook would select the default.
    const dir = await mkdtemp(`${link}.tmp.`);
    try {
      const staged = join(dir, "socket");
      await symlink(target, staged);
      if (readHookSocketLink(home, platform) !== current) throw new Error("hook socket link changed during update");
      await rename(staged, link);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return "repaired";
}

async function updatePointer(home: string, nodeDir: string, mode: ReconcileMode, platform: NodeJS.Platform) {
  const file = hookSocketPointerPath(home, platform);
  const current = readHookSocketPointer(home, platform);
  const target = mode === "uninstall" || nodeDir === defaultNodeDirectory(home, platform) ? undefined : cliSocketPath(nodeDir, "win32");
  if (current === target) return "ok";
  if (mode === "check") return "needs_repair";
  if (!target) {
    await unlink(file);
  } else {
    await ensureSecureDir(dirname(file));
    const dir = await mkdtemp(`${file}.tmp.`);
    try {
      const staged = join(dir, "hook.json");
      await writeFile(staged, encodeHookSocketPointer(nodeDir), { mode: 0o600 });
      if (readHookSocketPointer(home, platform) !== current) throw new Error("hook socket link changed during update");
      await rename(staged, file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return "repaired";
}

/** Report link errors on every hook file that uses the link, overriding even needs_trust while retaining manual_trust. */
export async function reconcileHookSocket(home: string, nodeDir: string, mode: ReconcileMode, files: AgentFileStatus[], platform: NodeJS.Platform = process.platform): Promise<void> {
  const hooks = files.filter((file) => file.kind === "hooks" && (file.state === "ok" || file.state === "repaired" || file.state === "needs_trust"));
  if (!hooks.length && mode !== "uninstall") return;
  try {
    const state = platform === "win32" ? await updatePointer(home, nodeDir, mode, platform) : await updateLink(home, nodeDir, mode, platform);
    for (const file of hooks) if (file.state === "ok") file.state = state;
  } catch (error) {
    for (const file of hooks) {
      file.state = "error";
      file.reason = error instanceof Error ? error.message : String(error);
    }
  }
}
