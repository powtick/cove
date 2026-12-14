// Local maintenance commands for an already running hub. This CLI never opens the hub's database.
import { userInfo } from "node:os";
import { resolve } from "node:path";
import type * as z from "zod";

import { type ErrorName, exitCodeOf } from "../../ops/index.js";
import { type Scheduler, systemScheduler, type TimerHandle } from "../../platform/clock.js";
import { promptLine, readStdinLine } from "../../platform/console.js";
import { readNodeFacts } from "../../platform/system.js";
import { callUnixRpc } from "../../platform/unix-rpc.js";
import { CLI_WAIT_POLL_INTERVAL_MS, RELEASE_CHECK_WAIT_MS, RELEASE_TOKEN_MAX_BYTES } from "../../shared/constants.js";
import { hubPaths } from "../boot/layout.js";
import { joinCommand } from "../nodes/install.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import {
  type AdminRequest,
  adminReplySchema,
  type PairingDone,
  PairingDoneSchema,
  ReleaseToken,
  ReleaseTokenSaved,
  type SetupDone,
  SetupDoneSchema,
  type SetupRequest,
  StatusSchema,
  UpgradeDoneSchema,
  waitingForHostAddresses,
} from "./protocol.js";
import { terminalQr } from "./qr.js";

interface AdminCliEnv {
  readonly dataDir: string;
  readonly nodeDir: string;
  readonly inherited: Readonly<Record<string, string>>;
}

export interface LocalJoin {
  readonly addr: string;
  readonly fingerprint: string;
  readonly token: string;
  readonly nodeDir: string;
}

export interface AdminCliControl {
  readonly version: string;
  readonly out: (line: string) => void;
  readonly err?: (line: string) => void;
  /** Whether `out` is an interactive terminal: only then is a pairing link drawn as a QR code too. */
  readonly isTTY: boolean;
  readonly joinLocal?: (input: LocalJoin) => Promise<boolean>;
}

const COMMON = "--data --json";
const FLAGS = {
  release_token: COMMON,
  upgrade: COMMON + " --bundle --stage-only",
  status: COMMON,
  setup: COMMON + " --domain --recovery --passphrase-env --join-local --node-dir",
  create_pairing: COMMON,
} as const;

const SWITCHES = new Set(["--json", "--join-local", "--stage-only"]);
export const ADMIN_USAGE = [
  "cove hub release-token [--data <dir>] [--json]",
  "cove hub upgrade [--bundle <version-directory>] [--stage-only] [--data <dir>] [--json]",
  "cove hub status [--data <dir>] [--json]",
  "cove hub setup [--data <dir>] [--domain <name>] [--recovery random|passphrase] [--passphrase-env <VAR>] [--join-local] [--node-dir <dir>] [--json]",
  "cove hub pair [--data <dir>] [--json]",
].join("\n");

function parseFlags(args: readonly string[], op: keyof typeof FLAGS): Map<string, string> | undefined {
  const allowed = new Set(FLAGS[op].split(" "));
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === undefined || !allowed.has(flag) || flags.has(flag)) return undefined;
    const value = SWITCHES.has(flag) ? "" : args[++i];
    if (value === undefined || (!SWITCHES.has(flag) && (value.length === 0 || value.startsWith("--")))) return undefined;
    flags.set(flag, value);
  }
  return flags;
}

function operation(args: readonly string[]): { op: keyof typeof FLAGS; rest: readonly string[] } | undefined {
  if (args[0] === "upgrade" || args[0] === "status" || args[0] === "setup") return { op: args[0], rest: args.slice(1) };
  if (args[0] === "release-token") return { op: "release_token", rest: args.slice(1) };
  if (args[0] === "pair") return { op: "create_pairing", rest: args.slice(1) };
  return undefined;
}

async function call<T>(path: string, request: AdminRequest, schema: z.ZodType<T>): Promise<Outcome<T>> {
  let text: string;
  try {
    text = await callUnixRpc(path, request);
  } catch {
    return refuse("host_unreachable");
  }
  try {
    const parsed = adminReplySchema(schema).safeParse(JSON.parse(text));
    if (!parsed.success) return refuse("internal");
    return parsed.data.ok ? ok(parsed.data.value) : refuse(parsed.data.error, parsed.data.data);
  } catch {
    return refuse("internal");
  }
}

function fromEnv(env: AdminCliEnv, name: string): string | undefined {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && Object.hasOwn(env.inherited, name) ? env.inherited[name] : undefined;
}

async function askSetup(env: AdminCliEnv, control: AdminCliControl, flags: ReadonlyMap<string, string>, install: "docker" | "direct"): Promise<SetupRequest | undefined> {
  const domainName = flags.get("--domain") ?? (await promptLine("Domain name: ", false));
  if (!domainName?.trim()) return undefined;
  const method = flags.get("--recovery") ?? "random";
  const passphraseEnv = flags.get("--passphrase-env");
  const passphrase = method !== "passphrase" ? undefined : passphraseEnv === undefined ? await promptLine("Recovery passphrase: ", true) : fromEnv(env, passphraseEnv);
  if (method === "passphrase" && !passphrase) return undefined;
  const { hostname, platform, arch, os_version, hardware_id, model } = await readNodeFacts({ nodeVersion: control.version, install });
  return {
    domain_name: domainName,
    system_user: fromEnv(env, "COVE_SETUP_USER")?.trim() || userInfo().username,
    recovery: passphrase === undefined ? { method: "random" } : { method: "passphrase", passphrase },
    device: { name: hostname, platform, arch, os_version, hardware_id, model },
  };
}

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

type CliSetupDone = SetupDone &
  (
    | { readonly node_join: "already_joined" }
    | { readonly node_join: "joined"; readonly next_command: string }
    | { readonly node_join: "manual" | "failed"; readonly join_token: string; readonly join_command: string; readonly install_command?: string }
  );

async function finishSetup(
  result: SetupDone,
  status: z.infer<typeof StatusSchema>,
  on: { readonly nodeDir: string; readonly dataDir: string },
  joinLocal: AdminCliControl["joinLocal"],
  join: boolean,
): Promise<CliSetupDone> {
  const { join_token: token, ...done } = result;
  const { nodeDir, dataDir } = on;
  if (token === undefined) return { ...done, node_join: "already_joined" };
  const direct = status.install === "direct";
  if (direct && join) {
    const joined = await joinLocal?.({ addr: status.local_addr, fingerprint: status.fingerprint, token, nodeDir }).catch(() => false);
    if (joined === true) return { ...done, node_join: "joined", next_command: "cove node run --node-dir " + quote(nodeDir) + " --hub-data-dir " + quote(dataDir) };
  }
  const addr = direct ? status.local_addr : (status.addrs[0] ?? status.local_addr);
  const manual = "cove node join --token-stdin --hub " + quote(addr) + " --fp " + quote(status.fingerprint);
  const pending = {
    ...done,
    node_join: direct && join ? ("failed" as const) : ("manual" as const),
    join_token: token,
    join_command: direct ? manual + " --node-dir " + quote(nodeDir) : manual,
  };
  if (direct) return pending;
  try {
    return { ...pending, install_command: joinCommand({ addr, fingerprint: status.fingerprint }) };
  } catch {
    // An address unsuited to the generated installer can still be passed safely to the existing binary.
    return pending;
  }
}

function reporter(json: boolean, control: AdminCliControl) {
  const draw = !json && control.isTTY;
  const fail = (error: ErrorName, hint?: string, data?: object): number => {
    const line = json
      ? JSON.stringify({ ok: false, error, ...(hint === undefined ? {} : { hint }), ...(data === undefined ? {} : { data }) })
      : "cove hub: " + error + (hint === undefined ? "" : "\n" + hint);
    (json ? control.out : (control.err ?? control.out))(line + "\n");
    return exitCodeOf(error);
  };
  return {
    print: (value: object, lines: string[]) => control.out((json ? JSON.stringify(value) : lines.join("\n")) + "\n"),
    /** A pairing link's QR code to print above it; nothing with --json or when the output is not a terminal. */
    qr: (link: string): string[] => (draw ? terminalQr(link) : []),
    fail,
    refused: (outcome: Extract<Outcome<unknown>, { ok: false }>, hint?: string) =>
      fail(outcome.error, hint ?? (outcome.error === "host_unreachable" ? "Start cove hub run with the same data directory and user." : undefined), outcome.data),
  };
}

interface CommandContext {
  readonly path: string;
  readonly dataDir: string;
  readonly flags: ReadonlyMap<string, string>;
  readonly report: ReturnType<typeof reporter>;
  readonly env: AdminCliEnv;
  readonly control: AdminCliControl;
}

async function statusCommand({ path, report }: CommandContext): Promise<number> {
  const status = await call(path, { op: "status", params: {} }, StatusSchema);
  if (!status.ok) return report.refused(status);
  const s = status.value;
  report.print(s, [
    "Hub " + s.hub_id + " · " + s.version + " (" + s.install + ")",
    "Addresses: " + s.addrs.join(", "),
    "Fingerprint: " + s.fingerprint,
    "Online nodes: " + s.online_nodes,
    s.link === undefined ? "Not set up. Run cove hub setup." : "Link: " + s.link,
  ]);
  return 0;
}

const WAIT_FOR_HOST = "Wait for the host node to report its addresses, then run cove hub pair in the container.";

function setupLines(done: CliSetupDone, status: z.infer<typeof StatusSchema>, qr: (link: string) => string[]): string[] {
  const { install, addrs } = status;
  // Only the first run's link carries a pairing code; the plain one again on a re-run pairs nothing, so no QR.
  const lines = waitingForHostAddresses(install, addrs) ? [WAIT_FOR_HOST] : done.already ? ["Link: " + done.link] : [...qr(done.link), "Pairing link: " + done.link];
  if (done.recovery_key !== undefined) lines.push("Recovery key (save it now, shown once): " + done.recovery_key);
  if (done.node_join === "already_joined") return [...lines, install === "docker" ? "The host node is already connected." : "The hub's device already has a node."];
  if (done.node_join === "joined") return [...lines, "Local node joined. Start it with " + done.next_command];
  if (done.node_join === "failed") lines.push("The domain is set up, but local enrollment failed. Re-run setup --join-local or use the join code below.");
  else if (install === "docker") lines.push("Run the installer on the host, not in the hub container.");
  else lines.push("To enroll the local node automatically, re-run setup with --join-local.");
  lines.push("Node join code (one use): " + done.join_token);
  if (done.install_command !== undefined) lines.push("On the host, run " + done.install_command + " and paste the code at the prompt.");
  lines.push("With cove already installed, pass the code via stdin to " + done.join_command);
  return lines;
}

async function setupCommand({ path, dataDir, flags, report, env, control }: CommandContext): Promise<number> {
  const method = flags.get("--recovery") ?? "random";
  if ((method !== "random" && method !== "passphrase") || (flags.has("--passphrase-env") && method !== "passphrase")) return report.fail("invalid_params", ADMIN_USAGE);
  const status = await call(path, { op: "status", params: {} }, StatusSchema);
  if (!status.ok) return report.refused(status);
  const initial = status.value.setup_done ? undefined : await askSetup(env, control, flags, status.value.install).catch(() => undefined);
  if (!status.value.setup_done && initial === undefined) {
    return report.fail("invalid_params", "Supply a domain name, by terminal prompt or --domain. For passphrase recovery in a pipe, use --passphrase-env.");
  }
  const out = await call(path, { op: "setup", params: initial === undefined ? {} : { initial } }, SetupDoneSchema);
  if (!out.ok) return report.refused(out);
  const done = await finishSetup(out.value, status.value, { nodeDir: flags.get("--node-dir") ?? env.nodeDir, dataDir }, control.joinLocal, flags.has("--join-local"));
  report.print(done, setupLines(done, status.value, report.qr));
  return done.node_join === "failed" ? 1 : 0;
}

async function pairCommand({ path, report }: CommandContext): Promise<number> {
  const out = await call(path, { op: "create_pairing", params: {} }, PairingDoneSchema);
  if (!out.ok) {
    if (out.data?.waiting_for_host_addresses === true) return report.refused(out, WAIT_FOR_HOST);
    return report.refused(out, out.error === "setup_not_done" ? "Run cove hub setup first." : undefined);
  }
  const done: PairingDone = out.value;
  report.print(done, [...report.qr(done.link), "Pairing link (one use): " + done.link, "Expires at: " + done.expires_at]);
  return 0;
}

async function upgradeCommand({ path, flags, report, env }: CommandContext): Promise<number> {
  if (env.inherited.ABP_SESSION_ID) return report.fail("forbidden");
  const bundle = flags.get("--bundle");
  const stage = flags.has("--stage-only");
  if (stage && !bundle) return report.fail("invalid_params", ADMIN_USAGE);
  const out = await call(path, { op: "upgrade", params: { ...(bundle && { bundle: resolve(bundle) }), stage_only: stage } }, UpgradeDoneSchema);
  if (!out.ok) return report.refused(out, bundle && out.error === "invalid_params" ? "Check the version directory, release signature and compiled signing key." : undefined);
  report.print(out.value, [out.value.round ? "Update " + out.value.version + ": " + out.value.round.state : "Release cached: " + out.value.version]);
  return out.value.round?.state === "failed" ? 1 : 0;
}

/** Keep each admin request short while a release download may take several minutes. */
export async function waitForReleaseCheck(read: () => Promise<Outcome<Pick<z.infer<typeof StatusSchema>, "release">>>, scheduler: Scheduler) {
  const deadline = Promise.withResolvers<undefined>();
  const timeout = scheduler.scheduleOnce(() => deadline.resolve(undefined), RELEASE_CHECK_WAIT_MS);
  let poll: TimerHandle | undefined;
  try {
    let next = read();
    for (;;) {
      const status = await Promise.race([next, deadline.promise]);
      if (!status) return refuse("release_check_failed", { reason: "network" });
      if (!status.ok) return status;
      const release = status.value.release;
      if (!release) return refuse("internal");
      if (!release.checking) {
        const error = release.check_error;
        return error ? refuse(error.name, { reason: error.reason }) : ok(undefined);
      }
      const ready = Promise.withResolvers<void>();
      poll = scheduler.scheduleOnce(ready.resolve, CLI_WAIT_POLL_INTERVAL_MS);
      next = ready.promise.then(read);
    }
  } finally {
    timeout.cancel();
    poll?.cancel();
  }
}

const TOKEN_STDIN_BYTES = RELEASE_TOKEN_MAX_BYTES + "\r\n".length;

async function releaseTokenCommand({ path, report, env }: CommandContext): Promise<number> {
  if (env.inherited.ABP_SESSION_ID) return report.fail("forbidden");
  const input = process.stdin.isTTY ? await promptLine("GitHub token: ", true) : await readStdinLine(TOKEN_STDIN_BYTES);
  const token = ReleaseToken.safeParse(input);
  if (!token.success) return report.fail("invalid_params", "Supply one token on standard input.");
  const out = await call(path, { op: "release_token", params: { token: token.data } }, ReleaseTokenSaved);
  if (!out.ok) return report.refused(out);
  const checked = await waitForReleaseCheck(() => call(path, { op: "status", params: {} }, StatusSchema), systemScheduler);
  if (!checked.ok) {
    const hint = checked.error === "release_check_failed" ? "Release token saved. Reason: " + checked.data?.reason : undefined;
    return report.refused(checked, hint);
  }
  report.print(out.value, ["Release token saved. Release check succeeded."]);
  return 0;
}

const COMMANDS = { release_token: releaseTokenCommand, upgrade: upgradeCommand, status: statusCommand, setup: setupCommand, create_pairing: pairCommand };

export async function runHubAdminCommand(args: readonly string[], env: AdminCliEnv, control: AdminCliControl): Promise<number> {
  const cmd = operation(args);
  const flags = cmd === undefined ? undefined : parseFlags(cmd.rest, cmd.op);
  const report = reporter(flags?.has("--json") ?? args.includes("--json"), control);
  if (cmd === undefined || flags === undefined) return report.fail("invalid_params", ADMIN_USAGE);
  const dataDir = flags.get("--data") ?? env.dataDir;
  return COMMANDS[cmd.op]({ path: hubPaths(dataDir).adminSocket, dataDir, flags, report, env, control });
}
