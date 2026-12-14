import * as z from "zod";

/**
 * An agent CLI version: dot-separated numbers with an optional pre-release
 * suffix (`1.2.3`, `0.40.0-alpha.1`). Only adapters interpret agent
 * versions. Missing trailing components count as zero, so `1.2` equals
 * `1.2.0`; a leading `v` and build metadata (`+…`) are ignored.
 */
export interface AgentVersion {
  readonly parts: readonly number[];
  readonly pre?: string;
}

/** Parses an agent version; `undefined` when malformed. */
export function parseAgentVersion(text: string): AgentVersion | undefined {
  let s = text.trim();
  if (s.startsWith("v")) s = s.slice(1);
  let pre: string | undefined;
  const dash = s.indexOf("-");
  if (dash >= 0) {
    pre = s.slice(dash + 1);
    s = s.slice(0, dash);
    if (pre === "") return undefined;
  }
  const plus = s.indexOf("+");
  if (plus >= 0) s = s.slice(0, plus);
  const parts: number[] = [];
  for (const part of s.split(".")) {
    if (!/^[0-9]+$/.test(part)) return undefined;
    const n = Number(part);
    if (!Number.isSafeInteger(n)) return undefined;
    parts.push(n);
  }
  return pre === undefined ? { parts } : { parts, pre };
}

/** Formats a version (`1.2.3-beta`). */
export function formatAgentVersion(version: AgentVersion): string {
  return version.parts.join(".") + (version.pre === undefined ? "" : `-${version.pre}`);
}

/** Orders versions: negative when `a < b`, zero when equal, positive when `a > b`. */
export function compareAgentVersions(a: AgentVersion, b: AgentVersion): number {
  const len = Math.max(a.parts.length, b.parts.length);
  for (let i = 0; i < len; i++) {
    const d = (a.parts[i] ?? 0) - (b.parts[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === undefined) return 1;
  if (b.pre === undefined) return -1;
  return a.pre < b.pre ? -1 : 1;
}

export const VersionRangeSchema = z
  .object({
    min: z.string().optional().describe("Lowest supported version (inclusive)."),
    below: z.string().optional().describe("First unsupported version (exclusive)."),
  })
  .describe("Half-open agent version range `[min, below)`; a missing bound is unbounded.");
export type VersionRange = z.infer<typeof VersionRangeSchema>;

/** Whether `version` is inside the range. Unparsable bounds never match. */
export function versionInRange(range: VersionRange, version: AgentVersion): boolean {
  const min = range.min === undefined ? undefined : parseAgentVersion(range.min);
  const below = range.below === undefined ? undefined : parseAgentVersion(range.below);
  if ((range.min !== undefined && !min) || (range.below !== undefined && !below)) return false;
  return (!min || compareAgentVersions(version, min) >= 0) && (!below || compareAgentVersions(version, below) < 0);
}

export const ManifestSchema = z
  .object({
    supported: VersionRangeSchema.optional().describe("Versions the adapter is meant to handle `[min, below)`. Absent: none yet."),
    tested: z.array(z.string()).optional().describe("Versions verified with the recorded scenarios."),
  })
  .describe("What an adapter claims about agent versions. A form may override the top-level manifest.");
export type Manifest = z.infer<typeof ManifestSchema>;

export const VersionSourceSchema = z
  .discriminatedUnion("from", [
    z.object({ from: z.literal("launch") }).describe("The product asks before launching (`--version`) and passes `agent_version`."),
    z.object({ from: z.literal("transcript"), field: z.string() }).describe("A field of the session record; the decoder reports it as the `agent_version` fact."),
    z.object({ from: z.literal("screen") }).describe("Read from the screen (a status line); the screen parser reports it."),
    z.object({ from: z.literal("none") }).describe("The program has no version that matters (a plain shell): always treated as tested."),
  ])
  .describe("Where the agent version comes from. When it becomes known mid-session, capabilities are resolved again.");
export type VersionSource = z.infer<typeof VersionSourceSchema>;

export const SupportStatusSchema = z
  .enum(["supported", "untested", "unsupported"])
  .describe("How well the adapter supports the agent at hand: `supported` (in range and tested), `untested` (in range, or version unknown, but not tested), `unsupported` (outside the range).");
export type SupportStatus = z.infer<typeof SupportStatusSchema>;

/**
 * Support status for an agent version: `supported` when tested, `untested`
 * when inside the supported range (or the version is unknown), `unsupported`
 * otherwise.
 */
export function manifestStatus(manifest: Manifest, version: string | undefined): SupportStatus {
  if (!manifest.supported) return "unsupported";
  const parsed = version === undefined ? undefined : parseAgentVersion(version);
  if (!parsed) return "untested";
  if (!versionInRange(manifest.supported, parsed)) return "unsupported";
  const tested = (manifest.tested ?? []).map(parseAgentVersion).some((t) => t !== undefined && compareAgentVersions(t, parsed) === 0);
  return tested ? "supported" : "untested";
}
