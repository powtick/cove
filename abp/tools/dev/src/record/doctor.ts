// `bun run record --doctor [agent]`: whether this machine can record an
// agent, and whether the recording sandbox keeps its guarantees.
//
// Each agent is checked for its program and version, where its sign-in can
// come from, and where its model setting comes from. Then a plain shell
// probe (not the agent) runs inside the same sandbox the recorder uses and
// checks, one by one, that the user's configuration is unreadable and
// unwritable, that the host's temporary directories are invisible, that the
// credentials are copies inside the lab (removed afterwards), and that the
// agent's children end with it.
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseAgentVersion, resolveProfile } from "@agent-bridge/adapter";

import { agentLab, baseEnv, type HiddenPaths, hiddenPaths, realHome, removeSecrets, type SandboxPrefix, sandboxPlatform, sandboxPrefix } from "./lab.js";
import type { RecordProfile } from "./profile.js";
import { HOOK_TOKEN } from "./recorder.js";
import { MACOS_TEMP_ROOTS, SANDBOX_PROGRAM } from "./sandbox.js";

/** One line of the doctor's report. */
export interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** What the doctor found for one agent. */
export interface DoctorReport {
  readonly agent: string;
  readonly checks: DoctorCheck[];
}

export interface DoctorOptions {
  readonly profiles: readonly RecordProfile[];
  readonly labRoot: string;
  /** The local agent environment file (`.abp-dev/agent-env.json`). */
  readonly envFile: string;
  /** The variables that file gives an agent (names are reported, never values). */
  readonly envFor: (profile: RecordProfile) => Record<string, string>;
  /** Files with credentials the recorder read, hidden in the sandbox. */
  readonly secretFiles: readonly string[];
}

const PROBE_TIMEOUT_MS = 30_000;
const KILL_TIMEOUT_MS = 5_000;

const versionPattern = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/;

/** Shell-quotes a word for the probe script. */
const sh = (word: string) => `'${word.replace(/'/g, "'\\''")}'`;

/** Every path the probe checks is inside the lab or is a prefix of it (`/tmp/abp-lab` holds the lab). */
function withinLab(path: string, lab: string): boolean {
  return path === lab || path.startsWith(`${lab}/`) || lab.startsWith(`${path}/`);
}

/** The probe: a plain shell script that records what it can see, read and write, then waits to be ended. */
function probeScript(options: {
  readonly out: string;
  readonly home: string;
  readonly tmp: string;
  readonly hidden: HiddenPaths;
  readonly copies: readonly string[];
  /** The login keychain, on macOS: it must not be readable from inside the sandbox. */
  readonly keychain?: string;
}): string {
  const lines = [
    `out=${sh(options.out)}`,
    `say() { printf '%s\\n' "$*" >> "$out"; }`,
    ...options.hidden.dirs.map(
      (d) =>
        `if [ -d ${sh(d)} ]; then e=$(ls -A ${sh(d)} 2>/dev/null | head -c 500); if [ -n "$e" ]; then say "hidden_dir fail ${d}: $e"; else say "hidden_dir ok ${d}"; fi; if touch ${sh(join(d, "abp-doctor-probe"))} 2>/dev/null; then say "writable_dir ${d}"; fi; fi`,
    ),
    ...options.hidden.files.map(
      (f) =>
        `if [ -f ${sh(f)} ]; then n=$(wc -c < ${sh(f)} 2>/dev/null || echo 0); if [ "\${n:-0}" -eq 0 ]; then say "hidden_file ok ${f}"; else say "hidden_file fail ${f}: $n bytes"; fi; if : >> ${sh(f)} 2>/dev/null; then say "writable_file ${f}"; fi; fi`,
    ),
    ...(options.keychain === undefined ? [] : [`if /usr/bin/security show-keychain-info ${sh(options.keychain)} >/dev/null 2>&1; then say "keychain_reachable"; else say "keychain_blocked ok"; fi`]),
    ...(options.hidden.local ? [`if touch ${sh(join(options.home, ".local", "abp-doctor-probe"))} 2>/dev/null; then say "writable_local"; fi`] : []),
    `say "tmpdir \${TMPDIR:-}"`,
    `case "\${TMPDIR:-}" in ${sh(options.tmp)}) say "tmpdir_in_lab ok";; *) say "tmpdir_in_lab fail";; esac`,
    `for t in ${["/tmp", ...MACOS_TEMP_ROOTS].map(sh).join(" ")}; do if [ -d "$t" ]; then ls -A "$t" 2>/dev/null | while IFS= read -r n; do say "tmp_entry $t/$n"; done; fi; done`,
    `if touch ${sh(join(MACOS_TEMP_ROOTS[0], "abp-doctor-outside"))} 2>/dev/null; then say "tmp_outside_writable"; fi`,
    `if touch "\${TMPDIR:-/nonexistent}/abp-doctor-probe" 2>/dev/null; then say "tmpdir_writable ok"; fi`,
    ...options.copies.map((c) => `if [ -r ${sh(c)} ]; then say "copy_readable ${c}"; else say "copy_unreadable ${c}"; fi`),
    `sh -c 'sleep 600' &`,
    `say "child $!"`,
    `sleep 600`,
    "",
  ];
  return lines.join("\n");
}

export interface ProbeResult {
  readonly lines: string[];
  readonly child?: number;
  /** Whether the child was alive before the process group was ended. */
  readonly childAlive: boolean;
  /** Whether it was gone afterwards. */
  readonly childEnded: boolean;
  readonly ran: boolean;
  readonly detail?: string;
}

/** Waits for `path` to hold `needle`, or the process to end. */
async function waitFor(path: string, needle: RegExp, proc: { exited: Promise<number> }): Promise<boolean> {
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  const exited = proc.exited.then(() => true);
  let done = false;
  void exited.then(() => {
    done = true;
  });
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      try {
        if (needle.test(readFileSync(path, "utf8"))) return true;
      } catch {
        // still being written
      }
    }
    if (done) return false;
    await Bun.sleep(50);
  }
  return false;
}

/** Whether a pid exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Ends a process group and waits for it. */
async function endGroup(proc: { pid: number; exited: Promise<number>; kill: (signal?: NodeJS.Signals) => void }): Promise<void> {
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
  const ended = await Promise.race([proc.exited.then(() => true), Bun.sleep(KILL_TIMEOUT_MS).then(() => false)]);
  if (!ended) {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
    await Promise.race([proc.exited, Bun.sleep(KILL_TIMEOUT_MS)]);
  }
}

/** Runs the probe inside the sandbox and reports what it found. */
async function runProbe(prefix: SandboxPrefix, lab: ReturnType<typeof agentLab>, hidden: HiddenPaths, copies: readonly string[], keychain?: string): Promise<ProbeResult> {
  const out = join(lab.root, "probe.txt");
  const script = join(lab.root, "probe.sh");
  rmSync(out, { force: true });
  writeFileSync(script, probeScript({ out, home: lab.home, tmp: prefix.env.TMPDIR, hidden, copies, ...(keychain === undefined ? {} : { keychain }) }));
  const env = { ...baseEnv(lab.home), ...prefix.env, PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" };
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([...prefix.argv, "/bin/sh", script], { env, cwd: lab.root, stdout: "ignore", stderr: "ignore", detached: true });
  } catch (error) {
    return { lines: [], childAlive: false, childEnded: true, ran: false, detail: (error as Error).message };
  }
  const found = await waitFor(out, /^child \d+$/m, proc);
  const text = existsSync(out) ? readFileSync(out, "utf8") : "";
  const lines = text.split("\n").filter((l) => l !== "");
  const child = lines.find((l) => l.startsWith("child "));
  const childPid = child === undefined ? undefined : Number(child.slice("child ".length));
  const childAlive = childPid !== undefined && alive(childPid);
  await endGroup(proc);
  const childEnded = childPid === undefined || !alive(childPid);
  return { lines, ...(childPid === undefined ? {} : { child: childPid }), childAlive, childEnded, ran: found, ...(found ? {} : { detail: "the probe did not start a child in time" }) };
}

/** The "agent installed" check; a `program()` that throws is reported, not thrown. */
export function programCheck(name: string, program: () => string): DoctorCheck {
  try {
    const path = program();
    accessSync(path, constants.X_OK);
    return { name: "agent installed", ok: true, detail: path };
  } catch (error) {
    return { name: "agent installed", ok: false, detail: `${name} cannot be run: ${(error as Error).message}` };
  }
}

/** One agent's report. */
async function checkAgent(options: DoctorOptions, profile: RecordProfile): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const lab = agentLab(join(options.labRoot, "doctor"), profile.short);
  rmSync(lab.root, { recursive: true, force: true });
  mkdirSync(lab.home, { recursive: true });
  const platform = sandboxPlatform();
  const sandboxProgram = SANDBOX_PROGRAM[platform];
  const tool = platform === "darwin" ? sandboxProgram : (Bun.which(sandboxProgram) ?? "");
  checks.push({
    name: "sandbox tool",
    ok: tool !== "" && existsSync(tool),
    detail: platform === "darwin" ? "sandbox-exec (macOS)" : tool === "" ? `${sandboxProgram} not found on PATH` : `${tool} (bubblewrap)`,
  });
  const secretEnv = options.envFor(profile);
  const envNames = Object.keys(secretEnv);
  const installed = programCheck(profile.short, () => profile.program());
  checks.push(installed);
  const program = installed.ok ? installed.detail : "";
  // The probe checks the same paths the sandbox hides; compute them once.
  const hidden = hiddenPaths(lab.lab, options.profiles, options.secretFiles);
  const prefix = sandboxPrefix(lab.lab, options.profiles, options.secretFiles, profile.short, hidden);
  if (program !== "" && tool !== "") {
    const env = { ...baseEnv(lab.home), ...profile.env(lab, secretEnv, { permissions: "allow" }), ...prefix.env };
    let text: string;
    try {
      const run = Bun.spawnSync([...prefix.argv, program, "--version"], { env, cwd: lab.root, stdout: "pipe", stderr: "pipe" });
      text = `${run.stdout.toString()}\n${run.stderr.toString()}`;
    } catch (error) {
      text = `\`${profile.short} --version\` could not run in the sandbox: ${(error as Error).message}`;
    }
    const version = versionPattern.exec(text)?.[1];
    const parsed = version === undefined ? undefined : parseAgentVersion(version);
    const status = version === undefined || parsed === undefined ? undefined : resolveProfile(profile.adapter, { form: "terminal", agent_version: version }).status;
    checks.push({
      name: "agent version",
      ok: parsed !== undefined,
      detail: parsed === undefined ? `no version in \`${profile.short} --version\`: ${text.trim().slice(0, 160)}` : `${version} (${status})`,
    });
  }
  let copies: string[] = [];
  try {
    copies = profile.setup(lab, { url: "http://127.0.0.1:1/hooks", token: HOOK_TOKEN }, secretEnv);
    if (copies.length > 0) {
      checks.push({
        name: "login placement",
        ok: true,
        detail: `${copies.length} credential file(s) copied into the lab (${copies.map((c) => c.split("/").at(-1)).join(", ")}), deleted after the run`,
      });
    } else if (envNames.length > 0) {
      checks.push({ name: "login placement", ok: true, detail: `no credential file; ${envNames.length} environment variable(s) from ${options.envFile} (${envNames.join(", ")})` });
    } else {
      checks.push({ name: "login placement", ok: false, detail: `no credential file copied and ${options.envFile} has no variables for this agent` });
    }
  } catch (error) {
    checks.push({ name: "login placement", ok: false, detail: `copying the credentials failed: ${(error as Error).message}` });
  }
  const model = profile.model({ permissions: "allow" });
  checks.push({
    name: "model setting",
    ok: true,
    detail: `"${model.label}" (${model.args.length > 0 ? `launch arguments ${model.args.join(" ")}` : "agent defaults"})${envNames.length > 0 ? `; environment from ${options.envFile}` : "; no environment file"}`,
  });
  const keychain = platform === "darwin" ? join(realHome(), "Library", "Keychains", "login.keychain-db") : undefined;
  const probe = await runProbe(prefix, lab, hidden, copies, keychain);
  const probeLines = probe.lines;
  const readProblems = probeLines.filter((l) => l.startsWith("hidden_dir fail") || l.startsWith("hidden_file fail"));
  checks.push({
    name: "hidden configuration unreadable",
    ok: probe.ran && readProblems.length === 0,
    detail: !probe.ran
      ? (probe.detail ?? "the probe did not run")
      : readProblems.length === 0
        ? `${hidden.dirs.length + hidden.files.length} path(s) checked: every one is empty or unreachable`
        : readProblems.join("; "),
  });
  // A write that reached the real path leaves the probe's name there; anything else stayed in the sandbox.
  const wroteDirs = probeLines.filter((l) => l.startsWith("writable_dir ")).map((l) => l.slice("writable_dir ".length));
  const wroteFiles = probeLines.filter((l) => l.startsWith("writable_file ")).map((l) => l.slice("writable_file ".length));
  const wroteLocal = probeLines.includes("writable_local");
  const leftBehind = wroteDirs.filter((d) => existsSync(join(d, "abp-doctor-probe")));
  for (const d of leftBehind) rmSync(join(d, "abp-doctor-probe"), { force: true });
  if (wroteLocal) rmSync(join(realHome(), ".local", "abp-doctor-probe"), { force: true });
  const writeProblems = [
    ...leftBehind.map((d) => `${d}/abp-doctor-probe was written`),
    ...wroteFiles.map((f) => `${f} was writable`),
    ...(wroteLocal ? [`${realHome()}/.local/abp-doctor-probe was written`] : []),
  ];
  checks.push({
    name: "hidden configuration unwritable",
    ok: probe.ran && writeProblems.length === 0,
    detail: writeProblems.length === 0 ? "no write reached the real configuration" : writeProblems.join("; "),
  });
  const tmpEntries = probeLines.filter((l) => l.startsWith("tmp_entry ")).map((l) => l.slice("tmp_entry ".length));
  const tmpOutside = tmpEntries.filter((p) => !withinLab(p, lab.lab));
  const outsideWrite = probeLines.includes("tmp_outside_writable");
  const outside = join(MACOS_TEMP_ROOTS[0], "abp-doctor-outside");
  if (existsSync(outside)) rmSync(outside, { force: true });
  const tmpProblems = [
    ...tmpOutside.map((p) => `${p} is visible`),
    ...(probeLines.includes("tmpdir_in_lab fail") ? [`TMPDIR is not in the lab: ${probeLines.find((l) => l.startsWith("tmpdir "))?.slice(6) ?? "unset"}`] : []),
    ...(probeLines.includes("tmpdir_writable ok") ? [] : ["the lab's own TMPDIR is not writable"]),
    ...(platform === "darwin" && outsideWrite ? ["another program's /private/tmp was writable"] : []),
  ];
  checks.push({
    name: "temporary directories private",
    ok: probe.ran && tmpProblems.length === 0,
    detail: tmpProblems.length === 0 ? "only the lab is visible, and its TMPDIR is writable" : tmpProblems.join("; "),
  });
  if (platform === "darwin") {
    const reachable = probeLines.includes("keychain_reachable");
    const probed = probeLines.some((l) => l.startsWith("keychain_blocked "));
    checks.push({
      name: "keychain unreachable",
      ok: probe.ran && probed && !reachable,
      detail: !probe.ran
        ? (probe.detail ?? "the probe did not run")
        : reachable
          ? "the login keychain could be read from inside the sandbox"
          : probed
            ? "the login keychain is not readable from inside the sandbox"
            : "the probe did not say whether the keychain is reachable",
    });
  }
  const copiesReadable = probeLines.filter((l) => l.startsWith("copy_readable ")).length;
  removeSecrets(copies);
  const copiesGone = copies.every((c) => !existsSync(c));
  checks.push({
    name: "credentials only as copies",
    ok: copies.length === 0 ? true : copiesReadable === copies.length && copiesGone,
    detail: copies.length === 0 ? "no credential file to copy" : `${copiesReadable}/${copies.length} readable in the lab, ${copiesGone ? "all deleted afterwards" : "not deleted"}`,
  });
  checks.push({
    name: "children end with the parent",
    ok: probe.childAlive && probe.childEnded,
    detail:
      probe.child === undefined
        ? (probe.detail ?? "no child process")
        : `child ${probe.child} was ${probe.childAlive ? "running" : "not running"} before the end and is ${probe.childEnded ? "gone" : "still running"} afterwards`,
  });
  rmSync(lab.root, { recursive: true, force: true });
  return { agent: profile.adapter.id, checks };
}

/** Runs the doctor for the given profiles (all of them when none is named). */
export async function doctor(options: DoctorOptions, only?: readonly RecordProfile[]): Promise<DoctorReport[]> {
  const reports: DoctorReport[] = [];
  for (const profile of only ?? options.profiles) reports.push(await checkAgent(options, profile));
  return reports;
}

/** Prints a report; returns whether every check passed. */
export function printDoctor(reports: readonly DoctorReport[]): boolean {
  let ok = true;
  for (const report of reports) {
    process.stdout.write(`${report.agent}\n`);
    for (const check of report.checks) {
      if (!check.ok) ok = false;
      process.stdout.write(`  ${check.ok ? "PASS" : "FAIL"}  ${check.name}: ${check.detail}\n`);
    }
  }
  return ok;
}
