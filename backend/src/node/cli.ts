// `cove node` subcommand runner (`run`, `status`, `join`) wiring `NodeRuntime` and the herdr-core terminal host.
import { join } from "node:path";
import { ABP_SESSION_ENV } from "@agent-bridge/adapter";

import { NODE_ROUTES } from "../ops/http.js";
import { type Clock, type Scheduler, systemClock, systemScheduler } from "../platform/clock.js";
import { createNodeJsonPoster, type NodeJsonPoster } from "../platform/node-join.js";
import { ensureHcLaunchAgent, manageNodeService, stopManagedNodeService } from "../platform/node-service.js";
import { augmentWindowsPath, type CommandRunner, createBunCommandRunner, defaultCoveBinary } from "../platform/process.js";
import { readNodeFacts } from "../platform/system.js";
import { RELEASE_PUBLIC_KEY } from "../shared/build.js";
import { NODE_DIR_ENV, NODE_LOCAL_FORMAT_VERSION, UPDATE_RESTART_EXIT } from "../shared/constants.js";
import { envValue } from "../shared/env.js";
import { scrubEnv } from "../shared/launch-env.js";
import { createLogger, type Logger } from "../shared/log.js";
import { TERMINAL_ID_ENV } from "../shared/terminal-hosts/herdr-core.js";
import { FileOutbox } from "./hub-link/outbox.js";
import { reconcileAgentFiles } from "./integrations/reconcile.js";
import { withTerminalEnv } from "./launcher/assemble.js";
import { NodeRuntime, type NodeRuntimeOptions } from "./runtime.js";
import { IdentityStore, MissingNodeIdentity } from "./storage/identity.js";
import { createNodePaths } from "./storage/paths.js";
import { recordNodeRun } from "./storage/run.js";
import { TerminalRecords } from "./terminal/records.js";
import { createHerdrCoreHost } from "./terminal-hosts/herdr-core/setup.js";

export type NodeJoinTokenSource = { readonly kind: "stdin" } | { readonly kind: "env"; readonly token: string } | { readonly kind: "auto" };

export type NodeCliCommand =
  | { readonly action: "service"; readonly mode: "install" | "uninstall"; readonly noStart: boolean; readonly nodeDir: string; readonly homeDir: string }
  | { readonly action: "agent-files"; readonly mode: "install" | "uninstall"; readonly homeDir: string; readonly bin?: string }
  | {
      readonly action: "run";
      readonly nodeDir: string;
      readonly homeDir: string;
      readonly hubDataDir?: string;
      readonly worktreesDir?: string;
      readonly install: "docker" | "direct";
    }
  | {
      readonly action: "status";
      readonly nodeDir: string;
    }
  | {
      readonly action: "join";
      readonly nodeDir: string;
      readonly tokenSource: NodeJoinTokenSource;
      readonly hubAddr: string;
      readonly fingerprint: string;
      readonly install: "docker" | "direct";
    };

export interface NodeCliDefaults {
  readonly nodeDir: string;
  readonly homeDir: string;
  readonly hubDataDir?: string;
  readonly joinToken?: string;
  readonly install?: "docker" | "direct";
}

export interface NodeCommandDeps {
  readonly nodeVersion: string;
  readonly selfBin: string;
  readonly selfPrefixArgs?: readonly string[];
  readonly baseEnv?: Readonly<Record<string, string>>;
  readonly clock?: Clock;
  readonly scheduler?: Scheduler;
  readonly joinPoster?: NodeJsonPoster;
  readonly runner?: CommandRunner;
  readonly log?: Logger;
  readonly writeOut?: (text: string) => void;
  readonly writeErr?: (text: string) => void;
  readonly readStdin?: () => Promise<string>;
  readonly isStdinTTY?: boolean;
  readonly runtimeOverrides?: Partial<NodeRuntimeOptions>;
  readonly onRuntimeCreated?: (runtime: NodeRuntime) => void;
  readonly registerSignals?: (onStop: (signal?: NodeJS.Signals) => void) => () => void;
  readonly platform?: NodeJS.Platform;
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function parseInstallKind(raw: string | undefined, fallback: "docker" | "direct"): { readonly ok: true; readonly value: "docker" | "direct" } | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, value: fallback };
  if (raw === "docker" || raw === "direct") return { ok: true, value: raw };
  return { ok: false, error: `invalid --install: ${raw} (expected docker or direct)` };
}

type ParseNodeResult = { readonly ok: true; readonly command: NodeCliCommand } | { readonly ok: false; readonly error: string };

const JOIN_VALUE_FLAGS = new Set(["--hub", "--fp", "--fingerprint", "--node-dir", "--install"]);
const JOIN_USAGE = "usage: cove node join --token-stdin --hub <host:port> --fp <base64-spki> [--node-dir <dir>] (or set COVE_JOIN_TOKEN)";
const ARGV_TOKEN_ERROR = "join token must not be passed in argv; pipe to stdin with --token-stdin or set COVE_JOIN_TOKEN";
const MAX_JOIN_TOKEN_BYTES = 4096;

function findJoinArgvTokenError(rest: readonly string[]): string | undefined {
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === undefined) continue;
    if (arg === "--token" || arg.startsWith("--token=")) return ARGV_TOKEN_ERROR;
    if (JOIN_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (arg === "--token-stdin") continue;
    if (!arg.startsWith("-")) return ARGV_TOKEN_ERROR;
  }
  return undefined;
}

function parseJoinArgs(rest: readonly string[], nodeDir: string, defaults: NodeCliDefaults): ParseNodeResult {
  const argvTokenErr = findJoinArgvTokenError(rest);
  if (argvTokenErr !== undefined) return { ok: false, error: argvTokenErr };

  const hubAddr = flagValue(rest, "--hub");
  const fingerprint = flagValue(rest, "--fp") ?? flagValue(rest, "--fingerprint");
  const install = parseInstallKind(flagValue(rest, "--install"), defaults.install ?? "direct");
  if (!install.ok) return install;
  if (!hubAddr || !fingerprint) {
    return { ok: false, error: JOIN_USAGE };
  }

  const tokenSource: NodeJoinTokenSource = rest.includes("--token-stdin")
    ? { kind: "stdin" }
    : defaults.joinToken !== undefined && defaults.joinToken.trim().length > 0
      ? { kind: "env", token: defaults.joinToken.trim() }
      : { kind: "auto" };

  return { ok: true, command: { action: "join", nodeDir, tokenSource, hubAddr, fingerprint, install: install.value } };
}

function parseRunArgs(rest: readonly string[], nodeDir: string, defaults: NodeCliDefaults): ParseNodeResult {
  const allowed = ["--node-dir", "--home", "--hub-data-dir", "--worktrees-dir", "--install"];
  for (let i = 0; i < rest.length; i += 2) {
    if (!allowed.includes(rest[i] ?? "") || !rest[i + 1] || rest[i + 1]?.startsWith("--")) return { ok: false, error: "invalid node run option" };
  }
  const homeDir = flagValue(rest, "--home") ?? defaults.homeDir;
  const hubDataDir = flagValue(rest, "--hub-data-dir") ?? defaults.hubDataDir;
  const worktreesDir = flagValue(rest, "--worktrees-dir");
  const install = parseInstallKind(flagValue(rest, "--install"), defaults.install ?? "direct");
  if (!install.ok) return install;
  return {
    ok: true,
    command: {
      action: "run",
      nodeDir,
      homeDir,
      ...(hubDataDir === undefined ? {} : { hubDataDir }),
      ...(worktreesDir === undefined ? {} : { worktreesDir }),
      install: install.value,
    },
  };
}

function parseAgentFilesArgs(rest: readonly string[], defaults: NodeCliDefaults): ParseNodeResult {
  const [mode, ...flags] = rest;
  if (mode !== "install" && mode !== "uninstall") return { ok: false, error: "usage: cove node agent-files install|uninstall [--home <dir>] [--bin <cove>]" };
  for (let i = 0; i < flags.length; i += 2)
    if (!(flags[i] === "--home" || flags[i] === "--bin") || !flags[i + 1] || flags[i + 1]?.startsWith("--")) return { ok: false, error: "invalid agent-files option" };
  const bin = flagValue(flags, "--bin");
  return { ok: true, command: { action: "agent-files", mode, homeDir: flagValue(flags, "--home") ?? defaults.homeDir, ...(bin ? { bin } : {}) } };
}

function parseServiceArgs(rest: readonly string[], defaults: NodeCliDefaults): ParseNodeResult {
  const [mode, ...flags] = rest;
  const usage = { ok: false, error: "usage: cove node service install [--node-dir <dir>] [--no-start] | uninstall [--node-dir <dir>]" } as const;
  if (mode !== "install" && mode !== "uninstall") return usage;
  let nodeDir: string | undefined;
  let noStart = false;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === "--no-start" && mode === "install") {
      noStart = true;
    } else if (flags[i] === "--node-dir" && nodeDir === undefined) {
      nodeDir = flags[++i];
      if (!nodeDir || nodeDir.startsWith("--")) return usage;
    } else return usage;
  }
  return { ok: true, command: { action: "service", mode, noStart, nodeDir: nodeDir ?? defaults.nodeDir, homeDir: defaults.homeDir } };
}

export function parseNodeArgs(args: readonly string[], defaults: NodeCliDefaults): ParseNodeResult {
  const sub = args[0] === undefined || args[0].startsWith("-") ? "run" : args[0];
  const rest = args[0] === sub ? args.slice(1) : args;
  if (sub === "service") return parseServiceArgs(rest, defaults);
  if (sub === "agent-files") return parseAgentFilesArgs(rest, defaults);
  const nodeDir = flagValue(rest, "--node-dir") ?? defaults.nodeDir;
  if (sub === "status") return { ok: true, command: { action: "status", nodeDir } };
  if (sub === "join") return parseJoinArgs(rest, nodeDir, defaults);
  if (sub === "run") return parseRunArgs(rest, nodeDir, defaults);
  return { ok: false, error: `unknown node subcommand: ${sub} (expected run, status, join, service, or agent-files)` };
}

function defaultRegisterSignals(onStop: (signal: NodeJS.Signals) => void): () => void {
  const listeners = (["SIGTERM", "SIGINT", "SIGHUP"] as const).map((signal) => {
    const handler = () => onStop(signal);
    process.on(signal, handler);
    return () => process.off(signal, handler);
  });
  return () => {
    for (const remove of listeners) remove();
  };
}

function buildJoinUrl(hubAddr: string): string {
  const withScheme = hubAddr.includes("://") ? hubAddr : `https://${hubAddr}`;
  const url = new URL(withScheme);
  if (url.protocol === "wss:") url.protocol = "https:";
  else if (url.protocol === "ws:") url.protocol = "http:";
  url.pathname = "/node/join";
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function defaultReadStdin(): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : new Uint8Array(chunk);
    total += bytes.byteLength;
    if (total > MAX_JOIN_TOKEN_BYTES) {
      throw new Error("join token exceeds maximum length");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function resolveJoinToken(source: NodeJoinTokenSource, deps: NodeCommandDeps): Promise<{ readonly ok: true; readonly token: string } | { readonly ok: false; readonly error: string }> {
  let raw: string;
  if (source.kind === "env") {
    raw = source.token;
  } else {
    if (source.kind === "auto" && deps.isStdinTTY !== false) {
      return { ok: false, error: JOIN_USAGE };
    }
    try {
      raw = await (deps.readStdin ?? defaultReadStdin)();
    } catch {
      return { ok: false, error: "failed to read join token from stdin" };
    }
  }
  const token = raw.trim();
  if (token.length === 0 || /[\r\n]/.test(token)) {
    return { ok: false, error: "missing or invalid join token (expected a single non-empty line via stdin or COVE_JOIN_TOKEN)" };
  }
  return { ok: true, token };
}

async function runNodeJoin(cmd: Extract<NodeCliCommand, { action: "join" }>, deps: NodeCommandDeps): Promise<number> {
  const writeOut = deps.writeOut ?? ((text: string) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text: string) => process.stderr.write(text));
  const resolved = await resolveJoinToken(cmd.tokenSource, deps);
  if (!resolved.ok) {
    writeErr(`cove node: ${resolved.error}\n`);
    return 2;
  }
  const poster = deps.joinPoster ?? createNodeJsonPoster();
  const facts = await readNodeFacts({ nodeVersion: deps.nodeVersion, install: cmd.install });
  const res = await poster.postJson({
    url: buildJoinUrl(cmd.hubAddr),
    body: { ...facts, token: resolved.token },
    fingerprint: cmd.fingerprint,
  });
  if (!res.ok) {
    writeErr(`node join failed (HTTP ${res.status}): ${JSON.stringify(res.body ?? {})}\n`);
    return 4;
  }
  const parsed = NODE_ROUTES["POST /node/join"].response.safeParse(res.body);
  if (!parsed.success) {
    writeErr(`invalid hub join response: ${parsed.error.message}\n`);
    return 1;
  }
  const paths = createNodePaths(cmd.nodeDir);
  const identity = new IdentityStore(paths.identityFile);
  await identity.save({
    format: NODE_LOCAL_FORMAT_VERSION,
    device_id: parsed.data.device_id,
    host_id: parsed.data.host_id,
    credential: parsed.data.credential,
    hub: { ...parsed.data.hub, ...(!parsed.data.hub.addrs.includes(cmd.hubAddr) && { fallback: cmd.hubAddr }) },
  });
  writeOut(`${JSON.stringify({ ok: true, device_id: parsed.data.device_id, host_id: parsed.data.host_id, node_dir: cmd.nodeDir })}\n`);
  return 0;
}

async function runNodeStatus(cmd: Extract<NodeCliCommand, { action: "status" }>, deps: NodeCommandDeps): Promise<number> {
  const writeOut = deps.writeOut ?? ((text: string) => process.stdout.write(text));
  const paths = createNodePaths(cmd.nodeDir);
  const identity = await new IdentityStore(paths.identityFile).load();
  const terminals = await new TerminalRecords(paths.terminalsFile).load();
  const outbox = new FileOutbox({ dir: paths.outboxDir });
  await outbox.read().catch(() => undefined);
  const summary = {
    node_dir: cmd.nodeDir,
    joined: identity !== undefined,
    ...(identity === undefined ? {} : { device_id: identity.device_id, host_id: identity.host_id, hub_id: identity.hub.id, hub_addrs: identity.hub.addrs }),
    terminals: terminals.length,
    outbox_pending_bytes: outbox.pendingBytes,
  };
  writeOut(`${JSON.stringify(summary, null, 2)}\n`);
  return 0;
}

const STRIPPED_CHILD_ENV = [
  "COVE_JOIN_TOKEN",
  "COVE_DATABASE_URL",
  "COVE_HUB_INIT_PASSWORD",
  ABP_SESSION_ENV,
  // A fresh terminal must not register as the pane that launched the node. The host assigns its own id.
  TERMINAL_ID_ENV,
  "HERDR_*",
  "TMUX*",
  "ZELLIJ*",
  "STY",
  "WINDOW",
  "WEZTERM_PANE",
  "KITTY_WINDOW_ID",
  "TERM_SESSION_ID",
  "ITERM_SESSION_ID",
];

/** Removes bootstrap secrets, the parent session id, and the launching terminal's identity before the node prepares a fresh terminal environment. */
export function sanitizeChildBaseEnv(env: Readonly<Record<string, string>>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return withTerminalEnv(augmentWindowsPath(scrubEnv(env, STRIPPED_CHILD_ENV, platform), platform), platform);
}

function runsAsManagedService(deps: NodeCommandDeps, nodeDir: string): boolean {
  return deps.baseEnv !== undefined && envValue(deps.baseEnv, NODE_DIR_ENV, deps.platform ?? process.platform) === nodeDir;
}

function stopRegisteredService(nodeDir: string, deps: NodeCommandDeps): Promise<boolean> {
  if (!runsAsManagedService(deps, nodeDir)) return Promise.resolve(false);
  const platform = deps.platform ?? process.platform;
  return stopManagedNodeService({ platform, pid: process.pid, uid: process.getuid?.(), nodeDir }, deps.runner ?? createBunCommandRunner());
}

async function reconcileManagedHc(cmd: Extract<NodeCliCommand, { action: "run" }>, deps: NodeCommandDeps, runner: CommandRunner, log: Logger) {
  if ((deps.platform ?? process.platform) !== "darwin" || !runsAsManagedService(deps, cmd.nodeDir) || deps.runtimeOverrides?.terminalHost) return;
  const registered = await ensureHcLaunchAgent(cmd.homeDir, runner).catch(() => undefined);
  if (registered?.exitCode !== 0) log.warn("hc_service_registration_failed", {});
}

function nodeTerminalHost(
  cmd: Extract<NodeCliCommand, { action: "run" }>,
  deps: NodeCommandDeps,
  platform: NodeJS.Platform,
  tools: { readonly scheduler: Scheduler; readonly runner: CommandRunner; readonly log: Logger },
) {
  return (
    deps.runtimeOverrides?.terminalHost ??
    createHerdrCoreHost({
      homeDir: cmd.homeDir,
      ...(deps.baseEnv === undefined ? {} : { baseEnv: deps.baseEnv }),
      platform,
      scheduler: tools.scheduler,
      runner: tools.runner,
      log: tools.log,
    })
  );
}

async function runNodeDaemon(cmd: Extract<NodeCliCommand, { action: "run" }>, deps: NodeCommandDeps): Promise<number> {
  const clock = deps.clock ?? systemClock;
  const scheduler = deps.scheduler ?? systemScheduler;
  const writeErr = deps.writeErr;
  const log = deps.log ?? createLogger({ now: () => clock.now(), ...(writeErr && { write: (line: string) => writeErr(`${line}\n`) }) });
  const runner = deps.runner ?? createBunCommandRunner();
  const platform = deps.platform ?? process.platform;
  const terminalHost = nodeTerminalHost(cmd, deps, platform, { scheduler, runner, log });
  const ownsHost = terminalHost !== deps.runtimeOverrides?.terminalHost;

  const sanitizedBaseEnv = deps.baseEnv === undefined ? undefined : sanitizeChildBaseEnv(deps.baseEnv, platform);

  const shutdown = Promise.withResolvers<number>();
  const unregister = (deps.registerSignals ?? defaultRegisterSignals)((signal?: NodeJS.Signals) => {
    if (signal) log.info("node_signal", { signal, pid: process.pid, ppid: process.ppid });
    shutdown.resolve(0);
  });
  try {
    const runtime = await NodeRuntime.create({
      nodeDir: cmd.nodeDir,
      homeDir: cmd.homeDir,
      ...(cmd.hubDataDir === undefined ? {} : { hubDataDir: cmd.hubDataDir }),
      worktreesDir: cmd.worktreesDir ?? join(cmd.homeDir, ".cove", "worktrees"),
      nodeVersion: deps.nodeVersion,
      platform,
      ...(deps.selfPrefixArgs && deps.selfPrefixArgs.length > 0 ? {} : { selfBin: deps.selfBin }),
      ...(sanitizedBaseEnv === undefined ? {} : { baseEnv: sanitizedBaseEnv }),
      install: cmd.install,
      ...(RELEASE_PUBLIC_KEY && { releasePublicKeyPem: RELEASE_PUBLIC_KEY }),
      clock,
      scheduler,
      terminalHost,
      selfCommand: [deps.selfBin, ...(deps.selfPrefixArgs ?? [])],
      onRestartForUpdate: async () => {
        shutdown.resolve(UPDATE_RESTART_EXIT);
      },
      log,
      ...deps.runtimeOverrides,
    });

    const markStopped = await recordNodeRun(runtime.paths.runFile, process.pid, clock, log);
    let code: number | "removed";
    try {
      await reconcileManagedHc(cmd, deps, runner, log);
      // Keep the node available to doctor even when the terminal service needs installation.
      const registration = await terminalHost.registrationError?.();
      if (registration) log.error(registration.name, { action: registration.action });
      await runtime.start();
      deps.onRuntimeCreated?.(runtime);
      log.info("node_started", {
        pid: process.pid,
        node_dir: cmd.nodeDir,
        reattached_terminals: runtime.reattachedTerminals.length,
      });

      code = await Promise.race([shutdown.promise, runtime.removed.then(() => "removed" as const)]);
      log.info("node_stopping", { detach_terminals: true });
    } finally {
      // Startup can fail after reattachment. Detach and drop this daemon's subscription even on a shared host.
      await runtime.stop().finally(() => runtime.terminals.close());
    }
    await markStopped?.();
    if (code !== "removed") return code;
    await stopRegisteredService(cmd.nodeDir, deps);
    return 0;
  } finally {
    unregister();
    if (ownsHost) terminalHost.close();
  }
}

function runServiceCommand(cmd: Extract<NodeCliCommand, { action: "service" }>, deps: NodeCommandDeps, platform: NodeJS.Platform) {
  const bin = deps.selfPrefixArgs?.length ? defaultCoveBinary(cmd.homeDir, platform) : deps.selfBin;
  const codexHome = (deps.baseEnv === undefined ? undefined : envValue(deps.baseEnv, "CODEX_HOME", platform)) ?? join(cmd.homeDir, ".codex");
  return manageNodeService(
    {
      ...cmd,
      bin,
      platform,
      codexHome,
      ...(deps.selfPrefixArgs?.length ? { args: deps.selfPrefixArgs } : {}),
      ...(deps.baseEnv === undefined ? {} : { env: deps.baseEnv }),
    },
    deps.runner ?? createBunCommandRunner(),
  );
}

export async function runNodeCommand(args: readonly string[], defaults: NodeCliDefaults, deps: NodeCommandDeps): Promise<number> {
  const writeErr = deps.writeErr ?? ((text: string) => process.stderr.write(text));
  const parsed = parseNodeArgs(args, defaults);
  if (!parsed.ok) {
    writeErr(`cove node: ${parsed.error}\n`);
    return 2;
  }
  switch (parsed.command.action) {
    case "service": {
      const result = await runServiceCommand(parsed.command, deps, deps.platform ?? process.platform);
      (deps.writeOut ?? ((text) => process.stdout.write(text)))(result.stdout);
      writeErr(result.stderr);
      return result.exitCode;
    }
    case "agent-files":
      return runAgentFiles(parsed.command, defaults, deps);
    case "status":
      return runNodeStatus(parsed.command, deps);
    case "join":
      return runNodeJoin(parsed.command, deps);
    case "run": {
      try {
        return await runNodeDaemon(parsed.command, deps);
      } catch (error) {
        if (error instanceof MissingNodeIdentity && (await stopRegisteredService(parsed.command.nodeDir, deps))) return 0;
        throw error;
      }
    }
  }
}

async function runAgentFiles(cmd: Extract<NodeCliCommand, { action: "agent-files" }>, defaults: NodeCliDefaults, deps: NodeCommandDeps) {
  const files = await reconcileAgentFiles(
    {
      homeDir: cmd.homeDir,
      bin: cmd.bin ?? deps.selfBin,
      args: cmd.bin ? undefined : deps.selfPrefixArgs,
      nodeDir: cmd.homeDir === defaults.homeDir ? defaults.nodeDir : undefined,
      codexHome: deps.baseEnv === undefined ? undefined : envValue(deps.baseEnv, "CODEX_HOME", deps.platform ?? process.platform),
      platform: deps.platform ?? process.platform,
      clock: deps.clock ?? systemClock,
    },
    cmd.mode,
  );
  (deps.writeOut ?? ((text) => process.stdout.write(text)))(JSON.stringify(files) + "\n");
  return files.some((file) => file.state === "error" || file.state === "corrupt" || file.state === "conflict") ? 1 : 0;
}
