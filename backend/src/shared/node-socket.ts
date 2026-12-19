// Local socket endpoints shared by the node, thin CLI and global hook entry. Unix uses a file socket
// (`cli.sock`) and a symlink (`hook.sock`); Windows uses a named pipe derived from the node directory and a
// pointer file (`hook.json`) for discovery without symlinks.
import { createHash } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";
import { basename, win32 } from "node:path";

import { isJsonObject } from "@agent-bridge/protocol";
import { isAbsolutePathFor, joinPathFor } from "./path-forms.js";

const socketName = "cli.sock";
const PIPE_PREFIX = "\\\\.\\pipe\\";
const HOOK_POINTER_FORMAT = 1;

export function defaultNodeDirectory(home: string, platform: NodeJS.Platform = process.platform): string {
  return joinPathFor(platform, home, ".cove", "node");
}

export function isNamedPipePath(path: string): boolean {
  return path.startsWith(PIPE_PREFIX);
}

/** The named pipe of a node directory: stable, case-insensitive and independent of path separators. */
export function nodePipePath(nodeDir: string): string {
  const normalized = win32
    .normalize(nodeDir)
    .replace(/[\\/]+$/, "")
    .toLowerCase();
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 24);
  return `${PIPE_PREFIX}cove-node-${digest}`;
}

export function cliSocketPath(nodeDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return nodePipePath(nodeDir);
  return joinPathFor(platform, nodeDir, socketName);
}

export function hookSocketLink(home: string, platform: NodeJS.Platform = process.platform): string {
  return joinPathFor(platform, home, ".cove", "hook.sock");
}

/** Windows discovery file for a non-default node directory. */
export function hookSocketPointerPath(home: string, platform: NodeJS.Platform = process.platform): string {
  return joinPathFor(platform, home, ".cove", "hook.json");
}

/** The file or link that selects the node for hooks without `COVE_NODE_DIR`. */
export function hookSocketTargetFile(home: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? hookSocketPointerPath(home, platform) : hookSocketLink(home, platform);
}

export function encodeHookSocketPointer(nodeDir: string): string {
  return `${JSON.stringify({ format: HOOK_POINTER_FORMAT, node_dir: nodeDir }, null, 2)}\n`;
}

/** Read the link itself so an offline custom node never falls through to the default node. */
export function readHookSocketLink(home: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const link = hookSocketLink(home, platform);
  try {
    const target = readlinkSync(link);
    if (!isAbsolutePathFor("posix", target) || basename(target) !== socketName) throw new Error(`Unrecognized hook socket link: ${link}`);
    return target;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Read the pointer file of a non-default node directory on Windows. */
export function readHookSocketPointer(home: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const file = hookSocketPointerPath(home, platform);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Unrecognized hook socket pointer: ${file}`);
  }
  if (!isJsonObject(raw) || raw.format !== HOOK_POINTER_FORMAT || typeof raw.node_dir !== "string" || !isAbsolutePathFor("win32", raw.node_dir)) {
    throw new Error(`Unrecognized hook socket pointer: ${file}`);
  }
  return cliSocketPath(raw.node_dir, "win32");
}

export function readHookSocketTarget(home: string, platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === "win32" ? readHookSocketPointer(home, platform) : readHookSocketLink(home, platform);
}
