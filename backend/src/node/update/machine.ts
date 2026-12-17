// Pure state/decision helpers for node self-update (`update` and `node_outdated` frames).
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import type { UpdateTargetState } from "../../shared/schemas/device.js";

export type ReleasePlatform = "macos" | "linux" | "windows";
export type ReleaseArch = "arm64" | "x64";

export interface UpdateRequest {
  readonly round?: string;
  readonly version: string;
  readonly sha256?: string;
}

export interface UpdateStatusReport {
  readonly round?: string;
  readonly version: string;
  readonly state: UpdateTargetState;
  readonly error?: string;
}

export const PendingUpdateSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  round: z.string().min(1).optional(),
  version: z.string().min(1),
  previous_version: z.string().min(1),
  bin_path: z.string().min(1),
  prev_bin_path: z.string().min(1),
  started_at: TimestampSchema,
});
export type PendingUpdateRecord = z.infer<typeof PendingUpdateSchema>;

/** Release binary and Ed25519 signature paths on hub (`docs/architecture/api.md` §5.2). */
export function releaseAssetPaths(version: string, platform: ReleasePlatform, arch: ReleaseArch): { readonly binaryPath: string; readonly signaturePath: string } {
  const base = `/releases/${encodeURIComponent(version)}/${platform}-${arch}/cove`;
  return { binaryPath: base, signaturePath: `${base}.sig` };
}

/** Reconciles an on-disk `update-pending.json` after restart against the running node version. */
export function decidePendingUpdateOutcome(pending: PendingUpdateRecord, runningVersion: string): UpdateStatusReport {
  if (runningVersion === pending.version) {
    return {
      ...(pending.round === undefined ? {} : { round: pending.round }),
      version: pending.version,
      state: "done",
    };
  }
  return {
    ...(pending.round === undefined ? {} : { round: pending.round }),
    version: pending.version,
    state: "failed",
    error: "rollback_start_failed",
  };
}
