// The lab: isolated homes, workspaces and the sandbox the agents run in.
//
// Every agent gets a home of its own under the lab (`<lab>/<agent>/home`),
// holding only copies of its credentials and a minimal configuration. Each
// scenario gets a new, empty git repository (`<lab>/<agent>/ws/<scenario>/repo`).
// Agents run in a sandbox (bubblewrap on Linux, `sandbox-exec` on macOS) in
// which the user's real agent configuration directories are empty or
// unreachable and the user's binaries are read-only: nothing an agent does
// in the lab can read or change the real global configuration, and no
// global instructions, memories, hooks, plugins or skills reach it.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, release, userInfo } from "node:os";
import { join, posix } from "node:path";

import type { AgentLab, RecordProfile, Workspace } from "./profile.js";
import { type SandboxPlatform, sandboxPlan } from "./sandbox.js";
import type { ScrubRule } from "./scrub.js";

export type { AgentLab, Workspace } from "./profile.js";

/** Default lab root. */
export const LAB_ROOT = "/tmp/abp-lab/step3";

/** The user's real home, resolved (it may be reached through a symlink). */
export function realHome(): string {
  return realpathSync(process.env.HOME ?? userInfo().homedir);
}

/** Joins lab paths in the style of the given lab root (POSIX paths stay `/` on any host). */
function labJoin(base: string, ...parts: string[]): string {
  return base.startsWith("/") || base.startsWith("\\") ? posix.join(base, ...parts) : join(base, ...parts);
}

export function agentLab(lab: string, short: string): AgentLab {
  const root = labJoin(lab, short);
  return { lab, short, root, home: labJoin(root, "home") };
}

/** A new, empty git repository with one empty commit, by a neutral author. Removes an older one of the same name. */
export function newWorkspace(lab: AgentLab, name: string): Workspace {
  const parent = join(lab.root, "ws", name);
  rmSync(parent, { recursive: true, force: true });
  const cwd = join(parent, "repo");
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd, env: gitEnv(lab), stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Example User");
  git("config", "user.email", "user@example.com");
  git("commit", "-q", "--allow-empty", "-m", "Initial commit");
  return { parent, cwd };
}

/** Git without the user's or the system's configuration. */
function gitEnv(lab: AgentLab): Record<string, string> {
  return { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: lab.home, GIT_CONFIG_NOSYSTEM: "1", LANG: "C.UTF-8", TZ: "UTC" };
}

/** Writes a file, creating its directory; `mode` for secrets. */
export function put(path: string, text: string, mode?: number): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(path, mode);
}

/** Copies a credential file into the lab, readable only by the user. */
export function copySecret(from: string, to: string): void {
  mkdirSync(join(to, ".."), { recursive: true });
  copyFileSync(from, to);
  chmodSync(to, 0o600);
}

/** Removes credential copies. */
export function removeSecrets(paths: readonly string[]): void {
  for (const p of paths) rmSync(p, { force: true });
}

/** A path relative to the real home, or absolute. */
const fromHome = (path: string, home = realHome()) => (path.startsWith("/") ? path : join(home, path));

/** The path with symlinks resolved (`/tmp` is `/private/tmp` on macOS), when it exists. */
function resolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The sandbox command prefix and the environment it adds (its own `TMPDIR` in the lab). */
export interface SandboxPrefix {
  readonly argv: string[];
  readonly labOnly?: true;
  readonly env: { TMPDIR: string };
}

/** The platform's sandbox, named when it is neither Linux nor macOS. */
export function sandboxPlatform(): SandboxPlatform {
  if (process.platform === "linux" || process.platform === "darwin") return process.platform;
  throw new Error(`recording needs Linux (bubblewrap) or macOS (sandbox-exec); this is ${process.platform}`);
}

/** The paths a sandbox hides, as they exist on this machine (resolved too, for macOS rules). */
export interface HiddenPaths {
  readonly dirs: string[];
  readonly files: string[];
  readonly local: boolean;
}

/** The directories and files a recording's sandbox hides, from the profiles, the lab and the recorder's secrets. */
export function hiddenPaths(lab: string, profiles: readonly RecordProfile[], secrets: readonly string[] = []): HiddenPaths {
  const platform = sandboxPlatform();
  const home = realHome();
  // macOS rules match the resolved path; the lab itself is often behind `/tmp`.
  const both = (paths: readonly string[]) => {
    const out = new Set<string>();
    for (const path of paths) {
      if (!existsSync(path)) continue;
      out.add(path);
      const real = resolved(path);
      if (real !== path) out.add(real);
    }
    return [...out];
  };
  const extraDirs = platform === "darwin" ? [join(home, "Library", "Keychains")] : [];
  const dirs = both([join(home, ".config"), ...profiles.flatMap((p) => p.hide.dirs).map((d) => fromHome(d, home)), ...extraDirs]).filter((d) => {
    try {
      return statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
  const parent = join(lab, "..");
  const envFiles = existsSync(parent)
    ? readdirSync(parent)
        .filter((n) => n.endsWith(".env"))
        .map((n) => join(parent, n))
    : [];
  const files = both([
    join(home, ".gitconfig"),
    ...profiles.flatMap((p) => p.hide.files).map((f) => fromHome(f, home)),
    ...envFiles.map((f) => fromHome(f, home)),
    ...secrets.map((f) => fromHome(f, home)),
  ]).filter((f) => {
    try {
      return statSync(f).isFile();
    } catch {
      return false;
    }
  });
  return { dirs, files, local: existsSync(join(home, ".local")) };
}

/**
 * The sandbox command prefix: the whole file system as it is, except every
 * known agent's global configuration (directories made empty or hidden,
 * files made empty or hidden), the user's general configuration
 * (`~/.config`, `~/.gitconfig`), the files with credentials the recorder
 * reads (`secrets`, and `*.env` next to the lab), and the user's local
 * binaries read-only. `/tmp` holds only the lab: an agent that looks around
 * the file system finds nothing of the host's other work.
 */
export function sandboxPrefix(lab: string, profiles: readonly RecordProfile[], secrets: readonly string[] = [], name = "recording", hidden?: HiddenPaths): SandboxPrefix {
  const platform = sandboxPlatform();
  mkdirSync(lab, { recursive: true });
  const labReal = realpathSync(lab);
  const tmp = join(lab, "tmp");
  mkdirSync(tmp, { recursive: true });
  // The caller may pass the paths it already computed (the doctor checks the same set with its probe).
  const paths = hidden ?? hiddenPaths(lab, profiles, secrets);
  const profile = join(lab, `.${name}.sandbox.sb`);
  const plan = sandboxPlan({
    platform,
    lab,
    labReal,
    home: realHome(),
    profile,
    tmp,
    hiddenDirs: paths.dirs,
    hiddenFiles: paths.files,
    local: paths.local,
    macosLabOnly: profiles.find((p) => p.short === name)?.macosLabOnly === true,
  });
  if (plan.profile !== undefined) writeFileSync(profile, plan.profile);
  return { ...plan, argv: [...plan.argv], env: { ...plan.env } };
}

/**
 * The host's time zone name (from where /etc/localtime points), when it is
 * not UTC. Some agents name it in their records whatever TZ says;
 * the sandbox cannot hide a symlink's target, so it is scrubbed.
 */
export function hostZone(): string | undefined {
  try {
    const zone = readlinkSync("/etc/localtime").split("zoneinfo/")[1];
    return zone && !/^(Etc\/)?UTC$/.test(zone) ? zone : undefined;
  } catch {
    return undefined;
  }
}

/** The base environment of every agent: no variables of the recorder's own session leak in. */
export function baseEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {
    HOME: home,
    PATH: "/usr/local/bin:/usr/bin:/bin",
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    TZ: "UTC",
    SHELL: "/bin/bash",
    USER: "user",
    LOGNAME: "user",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

/** A rule, and one for the resolved path when it differs (macOS agents name the resolved lab). */
function withResolved(from: string, to: string, reverse = false): ScrubRule[] {
  const rules: ScrubRule[] = [{ from, to, ...(reverse ? { reverse: true } : {}) }];
  const real = resolved(from);
  if (real !== from) rules.push({ from: real, to });
  return rules;
}

/** Replacements that make a recording neutral. */
export function scrubRules(lab: AgentLab, ws: Workspace, secrets: Readonly<Record<string, string>>, extra: readonly ScrubRule[] = []): ScrubRule[] {
  const home = realHome();
  const user = userInfo().username;
  const rules: ScrubRule[] = [
    ...withResolved(ws.cwd, "/path/to/repo", true),
    ...withResolved(lab.home, "/path/to/user", true),
    ...withResolved(ws.parent, "/path/to"),
    ...withResolved(lab.root, "/path/to/lab"),
    ...withResolved(lab.lab, "/path/to/lab"),
    ...withResolved("/tmp/abp-lab", "/path/to/lab"),
    { from: home, to: "/path/to/host-home" },
    { from: `/home/${user}`, to: "/path/to/host-home" },
    { from: user, to: "user" },
    { from: hostname(), to: "example-host" },
    { from: release(), to: "6.0.0-generic" },
    ...(hostZone() ? [{ from: hostZone()!, to: "Etc/UTC" }] : []),
    ...extra,
  ];
  for (const [name, value] of Object.entries(secrets)) {
    if (value.length < 6) continue;
    if (/TOKEN|KEY|SECRET/i.test(name)) rules.push({ from: value, to: "<redacted>" });
    if (/URL/i.test(name)) {
      try {
        const url = new URL(value);
        rules.push({ from: url.host, to: "gateway.example.com" });
        if (url.hostname !== url.host) rules.push({ from: url.hostname, to: "gateway.example.com" });
      } catch {
        rules.push({ from: value, to: "https://gateway.example.com" });
      }
    }
  }
  return rules;
}

/** Signature lines of the user's global instruction files (relative to the real home, or absolute), to check that none reached a recording. */
export function globalSignatures(files: readonly string[]): { file: string; lines: string[] }[] {
  const out: { file: string; lines: string[] }[] = [];
  for (const rel of new Set(files)) {
    const path = fromHome(rel);
    if (!existsSync(path) || !statSync(path).isFile()) continue;
    // Pieces of each line without quotes, backticks or other characters JSON would escape, long enough to be telling.
    const lines = readFileSync(path, "utf8")
      .split("\n")
      .flatMap((l) => l.replace(/^[\s#>*|-]+/, "").split(/[`"\\*|]+/))
      .map((piece) => piece.trim())
      // Words, not a lone identifier (a tool name is no evidence).
      .filter((piece) => [...piece].length >= 14 && (/\s/.test(piece) || /[^\x00-\x7f]/.test(piece)))
      .slice(0, 40);
    out.push({ file: rel, lines });
  }
  return out;
}

/** Replaces long strings under `value` with a marker of their size, and arrays or objects whose JSON is long, from `depth` 2 down (a line's own fields and the fields of its objects, such as an attachment's `type`, stay). */
export function omitLong(value: unknown, min: number, maxContainer = 1 << 30, depth = 0): unknown {
  if (typeof value === "string") return value.length >= min ? `<omitted: ${value.length} characters>` : value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= 2) {
    const size = JSON.stringify(value).length;
    if (size >= maxContainer) return `<omitted: ${size} bytes of JSON>`;
  }
  if (Array.isArray(value)) return value.map((v) => omitLong(v, min, maxContainer, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, omitLong(v, min, maxContainer, depth + 1)]));
}
