// Small pure helpers of the node launcher: the `_cove` launch extension, the service rule for external credentials, and safe resolution of a workspace subdirectory.
import { isAbsolute, relative, resolve } from "node:path";
import type { Ext } from "@agent-bridge/protocol";
import * as z from "zod";
import { COVE_EXT } from "../../ops/types/session.js";

/** Where a session's next launch should start (kept across `session/close` → `session/resume`). */
export interface SessionLaunchContext {
  readonly baseCwd: string;
  readonly workspaceId?: string;
  readonly subdir?: string;
}

const CoveLaunchExtSchema = z.object({
  [COVE_EXT]: z
    .object({
      launch: z.string().min(1).optional(),
      service: z.string().min(1).optional(),
    })
    .optional(),
});

export function launchStamp(ext: Ext | undefined) {
  const parsed = CoveLaunchExtSchema.safeParse(ext ?? {});
  return parsed.success ? parsed.data[COVE_EXT] : undefined;
}

export function externalCredentialsRequired(p11: boolean | undefined, service: string | undefined): boolean {
  return p11 === true || service !== undefined;
}

/** Removes a recorded workspace-relative subdir from a full cwd, matching case only on Windows. */
export function deriveBaseCwd(fullCwd: string, subdir: string, platform: NodeJS.Platform = process.platform): string {
  const parts = subdir
    .replace(/^[\\/]+|[\\/]+$/g, "")
    .split(/[\\/]+/)
    .filter((part) => part.length > 0 && part !== ".");
  if (parts.length === 0) return fullCwd;
  const fold = platform === "win32";
  const compared = fold ? fullCwd.toLowerCase() : fullCwd;
  for (const candidate of platform === "win32" ? ["\\", "/"] : ["/"]) {
    const suffix = `${candidate}${parts.join(candidate)}`;
    if (!compared.endsWith(fold ? suffix.toLowerCase() : suffix)) continue;
    const base = fullCwd.slice(0, fullCwd.length - suffix.length);
    if (base.length === 0) return candidate;
    if (fold && /^[A-Za-z]:$/.test(base)) return `${base}${candidate}`;
    return base;
  }
  return fullCwd;
}

export function resolveSafeSubdir(baseDir: string, subdir: string | undefined): { readonly ok: true; readonly cwd: string } | { readonly ok: false; readonly reason: string } {
  const root = resolve(baseDir);
  if (subdir === undefined || subdir.length === 0) return { ok: true, cwd: root };
  const target = resolve(root, subdir);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel) || rel.startsWith("/")) {
    return { ok: false, reason: `subdir escapes workspace root: ${subdir}` };
  }
  return { ok: true, cwd: target };
}
