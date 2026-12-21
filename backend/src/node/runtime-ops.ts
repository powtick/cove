// Workspace, file-panel, self-update, resource-sampler builders and `op_call` dispatcher for `NodeRuntime`.
import { join } from "node:path";
import type { Bridge } from "@agent-bridge/bridge";
import { isJsonObject, type JsonValue } from "@agent-bridge/protocol";
import * as z from "zod";
import { agentFileCheck } from "../ops/agent-file-check.js";
import { OPS, type OpResult } from "../ops/index.js";
import { OpenSessionParamsSchema } from "../ops/session.js";
import type { Scheduler } from "../platform/clock.js";
import type { NodeHttpClient } from "../platform/http.js";
import type { CommandRunner } from "../platform/process.js";
import type { SystemStatsReader } from "../platform/system.js";
import { RESOURCES_INTERVAL_S } from "../shared/constants.js";
import type { Logger } from "../shared/log.js";
import type { AgentFileStatus } from "../shared/schemas/device.js";
import type { AgentProber } from "./agents/prober.js";
import type { AgentSetupManager } from "./agents/setup.js";
import { handleFsBrowse } from "./fs/browse.js";
import { fileBusy, type HoldFileSlot } from "./fs/limiter.js";
import { FsOps } from "./fs/ops.js";
import { PathPolicy } from "./fs/policy.js";
import type { NodeFsPlatform } from "./fs/policy-rules.js";
import { handleFsSearch } from "./fs/search.js";
import type { OpCallOutcome } from "./hub-link/control.js";
import type { NodeOpName } from "./hub-link/control-machine.js";
import type { ReconcileMode } from "./integrations/plan.js";
import type { NodeLauncher } from "./launcher/launcher.js";
import type { RequestLedger } from "./requests/ledger.js";
import { ResourceSampler } from "./resources/sampler.js";
import type { LateRefs, NodeRuntimeOptions } from "./runtime-builders.js";
import type { IdentityStore } from "./storage/identity.js";
import type { NodePaths } from "./storage/paths.js";
import { diagnoseAndReportTerminalHost } from "./terminal-check.js";
import { NodeUpdater } from "./update/updater.js";
import { WorktreeOps } from "./worktrees/ops.js";
import type { RepoRegistry } from "./worktrees/repos.js";
import { WorktreeScanner } from "./worktrees/scanner.js";

/** `session/screen`: which session's visible screen the hub asks for. */
const SessionScreenParamsSchema = z.object({ session: z.string().min(1) });

function fsPlatformOf(platform: NodeJS.Platform): NodeFsPlatform {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  return "linux";
}

export function buildUpdater(deps: {
  readonly paths: NodePaths;
  readonly options: NodeRuntimeOptions;
  readonly http: NodeHttpClient;
  readonly runner: CommandRunner;
  readonly identity: IdentityStore;
  readonly refs: LateRefs;
  readonly log: Logger;
}): NodeUpdater {
  return new NodeUpdater({
    nodeVersion: deps.options.nodeVersion,
    pendingFile: deps.paths.updatePendingFile,
    ...(deps.options.selfBin === undefined ? {} : { binPath: deps.options.selfBin }),
    ...(deps.options.releasePlatform === undefined ? (deps.options.platform === "win32" ? { platform: "windows" as const } : {}) : { platform: deps.options.releasePlatform }),
    ...(deps.options.releaseArch === undefined ? {} : { arch: deps.options.releaseArch }),
    ...(deps.options.releasePublicKeyPem === undefined ? {} : { releasePublicKeyPem: deps.options.releasePublicKeyPem }),
    http: deps.http,
    runner: deps.runner,
    clock: deps.options.clock,
    getSource: () => {
      const id = deps.identity.current;
      const addr = deps.refs.control?.currentAddr ?? id?.hub.addrs[0];
      return id && addr ? { baseAddr: addr, fingerprint: id.hub.fingerprint } : undefined;
    },
    reportStatus: (status) => {
      deps.refs.control?.sendUpdateStatus(status);
    },
    ...(deps.options.probeUpdateBinary === undefined ? {} : { probeBinary: deps.options.probeUpdateBinary }),
    onRestartForUpdate: async () => {
      if (deps.options.onRestartForUpdate) {
        await deps.options.onRestartForUpdate();
      } else if (deps.refs.stopForUpdate) {
        await deps.refs.stopForUpdate();
      }
    },
    log: deps.log,
  });
}

export function buildWorkspaceSubsystems(deps: {
  readonly paths: NodePaths;
  readonly deviceId: string;
  readonly repos: RepoRegistry;
  readonly ledger: RequestLedger;
  readonly runner: CommandRunner;
  readonly statsReader: SystemStatsReader;
  readonly launcher: NodeLauncher;
  readonly options: NodeRuntimeOptions;
  readonly refs: LateRefs;
  readonly log: Logger;
}) {
  const platform = deps.options.platform ?? process.platform;
  const fsPlatform = deps.options.fsPlatform ?? fsPlatformOf(platform);
  const worktrees = new WorktreeScanner({
    deviceId: deps.deviceId,
    repos: deps.repos,
    runner: deps.runner,
    worktreesDir: deps.options.worktreesDir ?? join(deps.options.homeDir, ".cove", "worktrees"),
    liveSessionsForPath: (p) => deps.launcher.liveSessionsAt(p),
    platform,
    onChanged: (list) => deps.refs.control?.sendWorktrees(list),
  });
  deps.refs.worktrees = worktrees;
  const pathPolicy = new PathPolicy({
    homeDir: deps.options.homeDir,
    nodeDir: deps.paths.root,
    ...(deps.options.hubDataDir === undefined ? {} : { hubDataDir: deps.options.hubDataDir }),
    platform: fsPlatform,
  });
  const worktreeOps = new WorktreeOps({
    repos: deps.repos,
    scanner: worktrees,
    runner: deps.runner,
    ledger: deps.ledger,
    liveSessionsForPath: (path, projectIds) => deps.launcher.liveSessionsAt(path, projectIds),
    pathPolicy,
  });
  const resources = new ResourceSampler({
    reader: deps.statsReader,
    clock: deps.options.clock,
    scheduler: deps.options.scheduler,
    initialIntervalSeconds: RESOURCES_INTERVAL_S,
    onSample: (sample) => deps.refs.control?.sendResources(sample),
    log: deps.log,
  });
  return { worktrees, pathPolicy, worktreeOps, resources };
}

export function buildFsOps(deps: {
  readonly pathPolicy: PathPolicy;
  readonly runner: CommandRunner;
  readonly http: NodeHttpClient;
  readonly identity: IdentityStore;
  readonly launcher: NodeLauncher;
  readonly options: NodeRuntimeOptions;
  readonly refs: LateRefs;
  readonly makeId: () => string;
  readonly log: Logger;
}): FsOps {
  const fsPlatform = deps.options.fsPlatform ?? fsPlatformOf(deps.options.platform ?? process.platform);
  return new FsOps({
    policy: deps.pathPolicy,
    runner: deps.runner,
    clock: deps.options.clock,
    scheduler: deps.options.scheduler,
    generateId: deps.makeId,
    resolveSessionCwd: (s) => deps.launcher.cwdOf(s),
    onFsChanged: (watchId, paths) => {
      deps.refs.control?.sendFsChanged(watchId, paths);
    },
    http: deps.http,
    getBlobSource: () => {
      const id = deps.identity.current;
      const addr = deps.refs.control?.currentAddr ?? id?.hub.addrs[0];
      return id && addr ? { baseAddr: addr, bearerToken: id.credential, fingerprint: id.hub.fingerprint } : undefined;
    },
    ...(deps.options.trashMover === undefined ? {} : { trashMover: deps.options.trashMover }),
    trashPlatform: fsPlatform,
    platform: deps.options.platform ?? process.platform,
    ...(deps.options.watchFactory === undefined ? {} : { watchFactory: deps.options.watchFactory }),
    log: deps.log,
  });
}

async function terminalHostChecks(host: NodeRuntimeOptions["terminalHost"], refs: LateRefs, fix: boolean) {
  const registration = await host.registrationError?.();
  const session = await diagnoseAndReportTerminalHost(host, refs, fix && !registration);
  return [
    ...(registration ? [{ scope: "node", name: registration.name, ok: false, reason: registration.action }] : []),
    ...(session ? [{ scope: "node", name: session.name, ok: session.ok, ...(session.reason && { reason: session.reason }) }] : []),
  ] satisfies OpResult<"doctor/run">["checks"];
}

/** `session/open`: have the session open in the bridge, loading it from the hosted store when it is not open. */
async function openSession(bridge: Bridge | undefined, params: JsonValue): Promise<OpCallOutcome> {
  const parsed = OpenSessionParamsSchema.safeParse(params);
  if (!parsed.success) return { ok: false, error: { name: "invalid_params", retryable: false } };
  if (bridge === undefined) return { ok: false, error: { name: "not_resumable", retryable: false, message: "the node is not ready" } };
  if (bridge.engine.session(parsed.data.session) !== undefined) return { ok: true, result: {} };
  try {
    // A restart forgets sessions that are not running, so an archived session is read back from the hosted store.
    await bridge.openSession({ id: parsed.data.session, agent: parsed.data.agent, source: "terminal" });
  } catch (error) {
    return { ok: false, error: { name: "not_resumable", retryable: false, message: error instanceof Error ? error.message : String(error) } };
  }
  return { ok: true, result: {} };
}

/** Keep slow logs to the path and identifiers. Never log search queries or file contents. */
function fileOperation(op: NodeOpName, params: JsonValue, requestId: string | undefined, launcher: NodeLauncher, worktreeOps: WorktreeOps) {
  const fields = isJsonObject(params) ? params : {};
  const session = typeof fields.session === "string" ? fields.session : undefined;
  const request = requestId ?? (typeof fields.request_id === "string" ? fields.request_id : undefined);
  const path = fields.path ?? fields.cwd ?? (fields.checkout && isJsonObject(fields.checkout) ? fields.checkout.path : undefined);
  return {
    op,
    path: typeof path === "string" ? path : ((session && launcher.cwdOf(session)) ?? worktreeOps.pathOf(fields) ?? ""),
    ...(session && { session }),
    ...(request && { request_id: request }),
  };
}

export function createOpDispatcher(deps: {
  readonly terminalHost: NodeRuntimeOptions["terminalHost"];
  readonly reconcileFiles: (mode: ReconcileMode) => Promise<AgentFileStatus[]>;
  readonly worktreeOps: WorktreeOps;
  readonly pathPolicy: PathPolicy;
  readonly scheduler: Scheduler;
  readonly fsOps: FsOps;
  readonly setup: AgentSetupManager;
  readonly runner: CommandRunner;
  readonly launcher: NodeLauncher;
  readonly agents: AgentProber;
  readonly refs: LateRefs;
}) {
  const dispatch = async (op: NodeOpName, params: JsonValue, hold?: HoldFileSlot): Promise<OpCallOutcome> => {
    switch (op) {
      case "doctor/run": {
        const parsed = OPS["doctor/run"].params.safeParse(params);
        if (!parsed.success) return { ok: false, error: { name: "invalid_params", retryable: false } };
        const fix = parsed.data.fix ?? false;
        const files = await deps.reconcileFiles(fix ? "install" : "check");
        const checks = await terminalHostChecks(deps.terminalHost, deps.refs, fix);
        return { ok: true, result: { checks: [...checks, ...files.map(agentFileCheck)] } };
      }
      case "worktree/create":
        return deps.worktreeOps.create(params);
      case "worktree/restore":
        return deps.worktreeOps.restore(params);
      case "worktree/discard":
        return deps.worktreeOps.discard(params);
      case "worktree/remove":
        return deps.worktreeOps.remove(params);
      case "repo/add":
        return deps.worktreeOps.addRepo(params);
      case "repo/move":
        return deps.worktreeOps.moveRepo(params);
      case "repo/remove":
        return deps.worktreeOps.removeRepo(params);
      case "repo/discover":
        return deps.worktreeOps.discoverRepo(params);
      case "repo/branches":
        return deps.worktreeOps.branches(params);
      case "fs/search":
        return handleFsSearch(params, {
          resolveSessionCwd: (s) => deps.launcher.cwdOf(s),
          isDenied: (path) => deps.pathPolicy.isDenied(path),
          platform: deps.launcher.platform,
        });
      case "fs/list":
        return deps.fsOps.list(params);
      case "fs/read":
        return deps.fsOps.read(params);
      case "fs/write_chunk":
        return deps.fsOps.writeChunk(params);
      case "fs/write":
        return deps.fsOps.write(params);
      case "fs/trash":
        return deps.fsOps.trash(params);
      case "fs/download":
        return deps.fsOps.download(params, hold);
      case "fs/watch":
        return deps.fsOps.watch(params);
      case "fs/unwatch":
        return deps.fsOps.unwatch(params);
      case "fs/git_status":
        return deps.fsOps.gitStatus(params);
      case "fs/git_diff":
        return deps.fsOps.gitDiff(params);
      case "session/screen": {
        const parsed = SessionScreenParamsSchema.safeParse(params);
        if (!parsed.success) return { ok: false, error: { name: "invalid_params", retryable: false } };
        const screen = deps.launcher.screen(parsed.data.session);
        if (screen === undefined) return { ok: false, error: { name: "no_terminal", retryable: false } };
        return { ok: true, result: { cols: screen.cols, rows: screen.rows, lines: screen.lines } };
      }
      case "session/open":
        return openSession(deps.refs.bridge, params);
      case "agent/setup":
        return deps.setup.start(params);
      case "probe_agents": {
        const probed = await deps.agents.probeNow();
        deps.refs.control?.sendAgentsProbed(probed);
        return { ok: true, result: { count: probed.length } };
      }
      default:
        return { ok: false, error: { name: "internal", retryable: false, message: `node op ${op} is not implemented yet` } };
    }
  };

  return (op: NodeOpName, params: JsonValue, requestId?: string): Promise<OpCallOutcome> => {
    const { work } = deps.fsOps;
    // The browser admits its directory and Windows drive probes separately, under the same limit.
    if (op === "fs/browse") return handleFsBrowse(params, { policy: deps.pathPolicy, scheduler: deps.scheduler, work, ...(requestId && { requestId }) });
    if (op === "fs/unwatch" || !(op.startsWith("fs/") || op.startsWith("repo/") || op.startsWith("worktree/"))) return dispatch(op, params);

    const operation = fileOperation(op, params, requestId, deps.launcher, deps.worktreeOps);
    return work.run(operation, (hold) => dispatch(op, params, hold), fileBusy);
  };
}
