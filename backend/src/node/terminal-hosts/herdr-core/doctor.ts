// Inspect only the existing local socket. On macOS even the "hc server status" CLI may start a core.
import { posix } from "node:path";

import { ERROR_GUIDE } from "../../../ops/cli-errors.js";
import type { Scheduler } from "../../../platform/clock.js";
import type { CommandRunner } from "../../../platform/process.js";
import type { ByteStream, ByteStreamDialer } from "../../../platform/socket.js";
import { HC_LAUNCHD_LABEL, HC_PROTOCOL_GENERATION, MIN_HC_VERSION, TERMINAL_HOST_RECONNECT_INITIAL_MS, TERMINAL_HOST_TIMEOUT_MS } from "../../../shared/constants.js";
import { olderThan } from "../../../shared/version.js";
import { TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_UNAVAILABLE, type TerminalHostCheck } from "../host.js";
import { HcConnection } from "./connection.js";
import { hostAccessDenied } from "./errors.js";
import { HcRestartSchema, type HcStatus, HcStatusSchema, HcWaitedExitSchema } from "./schema.js";

interface Options {
  readonly uid: number;
  readonly homeDir: string;
  readonly socketPath: string;
  readonly runner: CommandRunner;
  readonly dialer: ByteStreamDialer;
  readonly scheduler: Scheduler;
}

export function hcLaunchTarget(uid: number): string {
  return `gui/${uid}/${HC_LAUNCHD_LABEL}`;
}

// macOS reserves the all-ones value for an unassigned audit session.
const NO_AUDIT_SESSION = 0xffffffff;

// launchctl print also contains unrelated services and environment variables. Only read the audit identity.
export function auditSession(listing: string, uid: number): number | undefined {
  const block = /^[ \t]*security context = \{([^{}]*)\}/m.exec(listing)?.[1];
  if (!block || Number(/^\s*uid = (\d+)\s*$/m.exec(block)?.[1]) !== uid) return undefined;
  const asid = Number(/^\s*asid = (\d+)\s*$/m.exec(block)?.[1]);
  return asid > 0 && asid < NO_AUDIT_SESSION ? asid : undefined;
}

export function hcSessionDecision(gui: number | undefined, processes: readonly (number | undefined)[], live: number, fix: boolean) {
  if (gui === undefined) return "no_desktop";
  if (!processes.length || processes.includes(undefined)) return "unknown";
  if (processes.every((session) => session === gui)) return "ok";
  if (live !== 0) return "busy";
  return fix ? "restart" : "mismatch";
}

const check = { name: "hc_gui_session", ok: true, login_keychain: { state: "readable" } };
const hints = {
  no_desktop: "Sign in to the macOS desktop and run cove doctor again.",
  unknown: "Check hc and run cove node service install from the macOS desktop.",
  busy: "Close all live hc terminals before running cove doctor --fix to restore login keychain access.",
  mismatch: "Run cove doctor --fix to restart idle hc in the desktop session for login keychain access.",
  retained: "The restarted hc or its holder is still outside the desktop session. Close all hc terminals and check hc server status from the desktop before retrying.",
  unverified: "Could not verify hc and its holder. Check hc server status from the desktop and rerun cove doctor.",
  failed: "Check the hc LaunchAgent from the macOS desktop and rerun cove doctor.",
  unreadable: "Unlock the login keychain in Keychain Access on the macOS desktop and rerun cove doctor.",
  probe_failed: "Check that hc can run /usr/bin/osascript from the macOS desktop and rerun cove doctor.",
};

function problem(reason: keyof typeof hints) {
  const action = hints[reason];
  let state = "unverified";
  let error = "hc_gui_session_unavailable";
  if (reason === "busy" || reason === "mismatch" || reason === "retained") {
    state = reason === "busy" ? "busy" : "mismatch";
    error = "hc_gui_session_mismatch";
  } else if (reason === "no_desktop") state = reason;
  else if (reason === "unreadable") {
    state = reason;
    error = "hc_keychain_unreadable";
  } else if (reason === "probe_failed") error = "hc_keychain_unavailable";
  return { name: check.name, ok: false, reason: `${error} • ${action}`, login_keychain: { state, action } };
}

async function launchctl(runner: CommandRunner, ...args: string[]) {
  const result = await runner.exec("launchctl", args, { timeoutMs: TERMINAL_HOST_TIMEOUT_MS });
  return result.exitCode === 0 ? result.stdout : "";
}

/** A matching label loaded from a different plist does not belong to this installation. */
export async function hcRegistrationError({ uid, homeDir, runner }: Pick<Options, "uid" | "homeDir" | "runner">) {
  const job = await launchctl(runner, "print", hcLaunchTarget(uid));
  const plist = posix.join(homeDir, "Library/LaunchAgents", `${HC_LAUNCHD_LABEL}.plist`);
  if (job.split("\n").some((line) => line.trim() === `path = ${plist}`)) return undefined;
  const name = "hc_service_not_registered";
  return { name, action: ERROR_GUIDE[name][1] };
}

async function sessionOf(options: Options, target: string) {
  return auditSession(await launchctl(options.runner, "print", target), options.uid);
}

async function statusOf(connection: HcConnection) {
  return HcStatusSchema.safeParse(await connection.call("server.status")).data;
}

async function withCore(options: Options, stream: ByteStream, inspect: (connection: HcConnection, status: HcStatus, closed: Promise<void>) => Promise<TerminalHostCheck>) {
  const closed = Promise.withResolvers<void>();
  const { connection, hello } = await HcConnection.open(stream, {
    framed: false,
    generation: HC_PROTOCOL_GENERATION,
    scheduler: options.scheduler,
    timeoutMs: TERMINAL_HOST_TIMEOUT_MS,
    onClosed: closed.resolve,
  });
  try {
    if (hello.generation !== HC_PROTOCOL_GENERATION || olderThan(hello.version, MIN_HC_VERSION)) return problem("unknown");
    const status = await statusOf(connection);
    return status ? await inspect(connection, status, closed.promise) : problem("unknown");
  } finally {
    connection.close();
  }
}

/** Only poll observations. Neither restart nor kickstart may be repeated. */
async function pollHandoff<T>(scheduler: Scheduler, observe: () => Promise<T | undefined>) {
  for (let waited = 0; ; waited += TERMINAL_HOST_RECONNECT_INITIAL_MS) {
    const result = await observe();
    if (result !== undefined || waited >= TERMINAL_HOST_TIMEOUT_MS) return result;
    await new Promise<void>((resolve) => scheduler.scheduleOnce(resolve, TERMINAL_HOST_RECONNECT_INITIAL_MS));
  }
}

// JXA is part of macOS. Inspect only the login keychain's status bits, never an item or its contents.
const UNREADABLE = 36;
const keychainProbe = `
ObjC.import("Security")
ObjC.bindFunction("exit", ["void", ["int"]])
if ($.SecKeychainSetUserInteractionAllowed(false) !== 0) $.exit(1)
const path = ObjC.unwrap($.NSHomeDirectory()) + "/Library/Keychains/login.keychain-db"
const keychain = Ref(), status = Ref()
const access = $.kSecUnlockStateStatus | $.kSecReadPermStatus
if ($.SecKeychainOpen(path, keychain) !== 0 ||
    $.SecKeychainGetStatus(keychain[0], status) !== 0 ||
    (status[0] & access) !== access) $.exit(${UNREADABLE})
`;

async function holderProblem(options: Options, connection: HcConnection, status: HcStatus, gui: number, repaired: boolean) {
  if (!status.holder || status.holder.pid === status.pid) return problem("unverified");
  const session = await sessionOf(options, `pid/${status.holder.pid}`);
  if (session === undefined || connection.closed) return problem("unverified");
  if (session === gui) return;
  if (repaired) return problem("retained");
  return problem(status.live ? "busy" : "mismatch");
}

async function checkKeychain(options: Options, connection: HcConnection, status: HcStatus, gui: number, repaired: boolean) {
  if (!status.holder && status.live !== 0) return problem("unverified");
  const argv = ["/usr/bin/osascript", "-l", "JavaScript", "-e", keychainProbe];
  const reply = await connection.call("terminal.run", { argv, no_parent: true, wait: true, rm: true }).catch(() => undefined);
  const exit = HcWaitedExitSchema.safeParse(reply).data?.wait.exit_code;
  if (exit === undefined) return problem("probe_failed");
  // The probe also brings up hc's lazy holder. Verify that process before reporting success.
  if (!status.holder) {
    const current = await statusOf(connection);
    if (current?.pid !== status.pid) return problem("unverified");
    const failure = await holderProblem(options, connection, current, gui, repaired);
    if (failure) return failure;
  }
  if (exit !== 0) return problem(exit === UNREADABLE ? "unreadable" : "probe_failed");
  return repaired ? { ...check, reason: "repaired" } : check;
}

async function verifyReplacement(options: Options, pid: number, gui: number) {
  // kickstart -p reports the process before it necessarily accepts connections.
  const stream = await pollHandoff(options.scheduler, () => options.dialer.dial(options.socketPath).catch(() => undefined));
  if (!stream) return problem("unverified");
  return withCore(options, stream, async (connection, status) => {
    if (status.pid !== pid || (await sessionOf(options, `gui/${options.uid}`)) !== gui) return problem("unverified");
    const core = await sessionOf(options, `pid/${pid}`);
    if (core === undefined) return problem("unverified");
    if (core !== gui) return problem("retained");
    if (status.holder) {
      const failure = await holderProblem(options, connection, status, gui, true);
      if (failure) return failure;
    }
    return checkKeychain(options, connection, status, gui, true);
  });
}

async function restartIdle(options: Options, connection: HcConnection, closed: Promise<void>, previous: HcStatus, gui: number) {
  if (await hcRegistrationError(options)) return problem("unknown");

  // Recheck every local terminal, including ones outside Cove, on the very same connection.
  const current = await statusOf(connection);
  if (current?.pid !== previous.pid || current.holder?.pid !== previous.holder?.pid) return problem("unknown");
  if (current.live !== 0) return problem("busy");
  // restart preserves holders even if a new terminal races this call. stop would kill their programs.
  if (!HcRestartSchema.safeParse(await connection.call("server.restart")).success) return problem("failed");
  const timeout = Promise.withResolvers<void>();
  const timer = options.scheduler.scheduleOnce(timeout.resolve, TERMINAL_HOST_TIMEOUT_MS);
  await Promise.race([closed, timeout.promise]);
  timer.cancel();
  if (!connection.closed) return problem("failed");
  // hc 0.1.23's disconnected, empty holder exits after its grace period. An immediate start could adopt it.
  // Even if it stays alive, bring the core back and judge only the holder it actually uses.
  if (current.holder) {
    const pid = String(current.holder.pid);
    await pollHandoff(options.scheduler, async () => {
      const result = await options.runner.exec("ps", ["-p", pid, "-o", "pid="], { timeoutMs: TERMINAL_HOST_RECONNECT_INITIAL_MS }).catch(() => undefined);
      return result?.stdout.trim() === pid ? undefined : true;
    });
  }
  const next = Number(await launchctl(options.runner, "kickstart", "-p", hcLaunchTarget(options.uid)));
  if (!Number.isSafeInteger(next) || next <= 0 || next === previous.pid) return problem("failed");
  return verifyReplacement(options, next, gui).catch(() => problem("unverified"));
}

/** Check the login session before asking the existing core to run the non-interactive probe. */
export async function diagnoseHc(options: Options, fix: boolean): Promise<TerminalHostCheck> {
  try {
    const gui = await sessionOf(options, `gui/${options.uid}`);
    if (gui === undefined) return problem("no_desktop");
    return await withCore(options, await options.dialer.dial(options.socketPath), async (connection, status, closed) => {
      const { pid, holder, live } = status;
      const processes = await Promise.all((holder ? [pid, holder.pid] : [pid]).map((id) => sessionOf(options, `pid/${id}`)));
      const decision = hcSessionDecision(gui, processes, live, fix);
      if (decision === "ok") return checkKeychain(options, connection, status, gui, false);
      if (decision !== "restart") return problem(decision);
      return restartIdle(options, connection, closed, status, gui);
    });
  } catch {
    return problem("unknown");
  }
}

/** Doctor check row for the Windows named pipe. */
export const HC_PIPE_CHECK = "hc_pipe_access";

/** On Windows the named pipe is the whole reachability check; Bun reports access denied and a busy pipe alike. */
export async function diagnoseHcPipe(options: { readonly socketPath: string; readonly dialer: ByteStreamDialer }): Promise<TerminalHostCheck> {
  try {
    const stream = await options.dialer.dial(options.socketPath);
    stream.close();
    return { name: HC_PIPE_CHECK, ok: true };
  } catch (error) {
    const denied = hostAccessDenied(error, "win32");
    return {
      name: HC_PIPE_CHECK,
      ok: false,
      reason: denied
        ? `${TERMINAL_HOST_ACCESS_DENIED} • hc is running with higher privileges or the pipe is busy; start it from a normal terminal or let the node start it.`
        : `${TERMINAL_HOST_UNAVAILABLE} • hc is not reachable; start it or let the node start it.`,
    };
  }
}
