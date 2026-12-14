// Local socket paths shared by the node, thin CLI and global hook entry.
import { readlinkSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";

const socketName = "cli.sock";

export function defaultNodeDirectory(home: string): string {
  return join(home, ".cove", "node");
}

export function cliSocketPath(nodeDir: string): string {
  return join(nodeDir, socketName);
}

export function hookSocketLink(home: string): string {
  return join(home, ".cove", "hook.sock");
}

/** Read the link itself so an offline custom node never falls through to the default node. */
export function readHookSocketLink(home: string): string | undefined {
  const link = hookSocketLink(home);
  try {
    const target = readlinkSync(link);
    if (!isAbsolute(target) || basename(target) !== socketName) throw new Error(`Unrecognized hook socket link: ${link}`);
    return target;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
