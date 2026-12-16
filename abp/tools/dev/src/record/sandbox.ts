// The sandbox an agent runs in while it is recorded, on Linux and macOS.
//
// Both platforms give the same guarantees: the agent cannot read the user's
// global configuration or credentials, cannot change them, sees a temporary
// directory of its own with nothing else of the host in it, and finds only
// the lab on `/tmp`.
//
// Linux runs under bubblewrap. macOS runs under `sandbox-exec` with an SBPL
// profile that denies those paths, and with `HOME` and `TMPDIR` pointed into
// the lab; the keychain is denied there too. What an agent needs to sign in
// is copied into the lab beforehand (for an agent signed in through the
// macOS keychain, the recorder reads that item once, read-only), so a
// recording never changes the real sign-in and never needs it again.
//
// The argument list and the profile text are built here as pure functions;
// the caller checks which paths exist, resolves symlinks and writes the
// profile. `tools/dev/test/sandbox.test.ts` holds both platforms' plans.

/** Where a recording's sandbox runs. */
export type SandboxPlatform = "linux" | "darwin";

/** The program each platform's sandbox runs. */
export const SANDBOX_PROGRAM: Readonly<Record<SandboxPlatform, string>> = { linux: "bwrap", darwin: "/usr/bin/sandbox-exec" };

/** The host's temporary roots the macOS profile denies (`/tmp` is its `/private/tmp`). */
export const MACOS_TEMP_ROOTS = ["/private/tmp", "/private/var/folders"] as const;

/** What a sandbox needs to know; paths are absolute and existing. */
export interface SandboxPaths {
  readonly platform: SandboxPlatform;
  /** The lab root (as the recorder names it). */
  readonly lab: string;
  /** The lab root with symlinks resolved (`/tmp` is `/private/tmp` on macOS). */
  readonly labReal: string;
  /** The user's real home, resolved. */
  readonly home: string;
  /** Where the macOS profile is written. */
  readonly profile: string;
  /** The directory the sandboxed program gets as `TMPDIR`. */
  readonly tmp: string;
  /** Directories the agent must not read or write. */
  readonly hiddenDirs: readonly string[];
  /** Files the agent must not read or write. */
  readonly hiddenFiles: readonly string[];
  /** `~/.local`, made read-only on Linux and not writable on macOS. */
  readonly local: boolean;
  /** An agent that cannot nest its own sandbox needs a lab-only write policy on macOS. */
  readonly macosLabOnly?: boolean;
}

/** What to run a sandboxed program with. */
export interface SandboxPlan {
  /** The command prefix; the program and its arguments follow it. */
  readonly argv: readonly string[];
  /** The program and its children can write regular files only in the lab. */
  readonly labOnly?: true;
  /** The macOS profile to write at `paths.profile`; Linux has none. */
  readonly profile?: string;
  /** Environment for the sandboxed program (its home and temporary directory already say the lab). */
  readonly env: Readonly<{ TMPDIR: string }>;
}

/**
 * The macOS keychain item services a sandboxed agent must not reach. `com.apple.SecurityServer` stays: it is the one certificate
 * validation goes through, and denying it breaks TLS in an agent (measured with Codex 0.174).
 */
const KEYCHAIN_SERVICES = ["com.apple.securityd.xpc", "com.apple.securityd"];

/** `/a/b/c` → `/a`, `/a/b` (without the root). */
function ancestors(path: string): string[] {
  const parts = path.split("/").filter((p) => p !== "");
  return parts.slice(0, -1).map((_p, i) => `/${parts.slice(0, i + 1).join("/")}`);
}

/** A path as an SBPL string: backslash and double quote escaped. */
export function sbplString(path: string): string {
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

/** The macOS sandbox profile: last matching rule wins, so allows follow the denies they refine. */
export function macosProfile(paths: SandboxPaths): string {
  const rules: string[] = ["(version 1)", "(allow default)"];
  const hide = (path: string) => rules.push(`(deny file-read* file-write* (subpath ${sbplString(path)}))`);
  const hideFile = (path: string) => rules.push(`(deny file-read* file-write* (literal ${sbplString(path)}))`);
  if (paths.macosLabOnly) {
    if (!MACOS_TEMP_ROOTS.some((root) => paths.labReal.startsWith(`${root}/`))) throw new Error("lab-only recording needs a dedicated temporary directory");
    hide(paths.home);
    rules.push('(deny file-write* (subpath "/"))', '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))');
  }
  for (const dir of paths.hiddenDirs) hide(dir);
  for (const file of paths.hiddenFiles) hideFile(file);
  // The user's local binaries stay readable; nothing under `~/.local` changes.
  if (paths.local) rules.push(`(deny file-write* (subpath ${sbplString(`${paths.home}/.local`)}))`);
  // The host's temporary directories hold other work: invisible, except the lab. Its ancestors stay stat-able, so an agent that
  // vets every path component (Claude Code refuses a path whose components it cannot examine) can reach the lab.
  for (const root of MACOS_TEMP_ROOTS) rules.push(`(deny file-read* file-write* (subpath ${sbplString(root)}))`);
  for (const ancestor of ancestors(paths.labReal))
    if (MACOS_TEMP_ROOTS.some((root) => ancestor === root || ancestor.startsWith(`${root}/`))) rules.push(`(allow file-read-metadata (literal ${sbplString(ancestor)}))`);
  rules.push(`(allow file-read* file-write* (subpath ${sbplString(paths.labReal)}))`);
  if (!paths.macosLabOnly && paths.lab !== paths.labReal) rules.push(`(allow file-read* file-write* (subpath ${sbplString(paths.lab)}))`);
  // Only credentials copied into the lab: the user's keychain stays out of reach.
  for (const service of KEYCHAIN_SERVICES) rules.push(`(deny mach-lookup (global-name ${sbplString(service)}))`);
  return `${rules.join("\n")}\n`;
}

/** The plan for one platform. */
export function sandboxPlan(paths: SandboxPaths): SandboxPlan {
  const env = { TMPDIR: paths.tmp };
  if (paths.platform === "darwin") {
    // Pass the policy directly so nothing in the writable lab can change it for a later launch.
    if (paths.macosLabOnly) return { argv: [SANDBOX_PROGRAM.darwin, "-p", macosProfile(paths)], labOnly: true, env };
    return {
      argv: [SANDBOX_PROGRAM.darwin, "-f", paths.profile],
      profile: macosProfile(paths),
      env,
    };
  }
  const args = [SANDBOX_PROGRAM.linux, "--dev-bind", "/", "/", "--die-with-parent", "--tmpfs", "/tmp"];
  // The lab is bound into the private /tmp when it is there; otherwise it is still visible through `/`.
  if (paths.labReal.startsWith("/tmp/") || paths.labReal.startsWith("/private/tmp/")) args.push("--bind", paths.labReal, paths.labReal);
  for (const dir of paths.hiddenDirs) args.push("--tmpfs", dir);
  for (const file of paths.hiddenFiles) args.push("--ro-bind", "/dev/null", file);
  if (paths.local) args.push("--ro-bind", `${paths.home}/.local`, `${paths.home}/.local`);
  args.push("--");
  return { argv: args, env };
}
