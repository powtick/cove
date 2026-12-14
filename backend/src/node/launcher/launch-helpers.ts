// Small pure helpers of the node launcher: the `_cove` launch extension, the service rule for external credentials, and safe resolution of a workspace subdirectory.
import { relative, resolve } from "node:path";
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

export function resolveSafeSubdir(baseDir: string, subdir: string | undefined): { readonly ok: true; readonly cwd: string } | { readonly ok: false; readonly reason: string } {
  const root = resolve(baseDir);
  if (subdir === undefined || subdir.length === 0) return { ok: true, cwd: root };
  const target = resolve(root, subdir);
  const rel = relative(root, target);
  if (rel.startsWith("..") || rel.startsWith("/")) {
    return { ok: false, reason: `subdir escapes workspace root: ${subdir}` };
  }
  return { ok: true, cwd: target };
}
