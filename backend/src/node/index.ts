// Public entrypoint for the Cove node runtime (B2).
export { DEFAULT_AGENT_ADAPTERS } from "../shared/agent-adapters.js";
export { AGENT_CATALOG, type AgentDescriptor, type AgentLoginCheck, type AgentSetupCommand, listAgentDescriptors } from "./agents/catalog.js";
export { type LoginHint, LoginHintScanner, stripAnsi } from "./agents/login-hints.js";
export { type ActiveAgentSetup, AgentProber, type AgentProberOptions, type LifecycleAgent } from "./agents/prober.js";
export { AgentSetupManager, type AgentSetupManagerOptions, type AgentSetupParams, AgentSetupParamsSchema, type LoginHintEvent } from "./agents/setup.js";
export { type NodeCliCommand, type NodeCliDefaults, type NodeCommandDeps, type NodeJoinTokenSource, parseNodeArgs, runNodeCommand } from "./cli.js";
export { CliSocketServer, type CliSocketServerOptions } from "./cli-socket/server.js";
export { type FsBrowseOptions, handleFsBrowse } from "./fs/browse.js";
export { type FsGitDeps, findGitRepoRoot, handleFsGitDiff, handleFsGitStatus, type RepoGitStatusSnapshot, readRepoGitStatus } from "./fs/git.js";
export {
  buildUntrackedFileHunks,
  type DiffHunk,
  detectMimeType,
  type GitMark,
  isBinaryContent,
  type ParsedGitStatus,
  type ParsedGitStatusItem,
  parseGitStatusPorcelainZ,
  parseUnifiedDiffHunks,
} from "./fs/git-diff-parse.js";
export { type FsBlobUploadSource, FsOps, type FsOpsOptions } from "./fs/ops.js";
export { PathPolicy, type PathPolicyOptions, type PathReadCheck, type PathWriteCheck, resolveCanonicalPath, type VerifiedDirResult, type VerifiedFileResult } from "./fs/policy.js";
export { deniedRelativePathsFor, isDeniedCanonicalPath, isPathWithin, type NodeFsPlatform, paginateSortedItems } from "./fs/policy-rules.js";
export { type FsSearchOptions, handleFsSearch } from "./fs/search.js";
export { FsWatchManager, type FsWatchManagerOptions } from "./fs/watch.js";
export { ControlLink, type ControlLinkCallbacks, type ControlLinkOptions, ControlRequestError, type OpCallHandler, type OpCallOutcome } from "./hub-link/control.js";
export { type ControlInput, ControlLinkMachine, type ControlOutput, type ControlState, HubFrameSchema, type WelcomeInfo } from "./hub-link/control-machine.js";
export { buildWsUrl, LinkManager, type LinkManagerOptions, type LinkTarget } from "./hub-link/links.js";
export { classifyOutboxError, FileOutbox, type FileOutboxFs, type FileOutboxOptions, type OutboxStateUpdate } from "./hub-link/outbox.js";
export {
  type AdapterLaunchSettingsMerger,
  type AssembledLaunch,
  type AssembleLaunchArgsInput,
  type AssembleLaunchOutcome,
  assembleLaunchArgs,
  extractLoggableLaunchKeyNames,
  mergeSettingsObjects,
  type SettingsMerger,
} from "./launcher/assemble.js";
export { type AttachmentSource, AttachmentStager, type AttachmentStagerOptions } from "./launcher/attachments.js";
export { type LaunchParamsRequest, type LaunchParamsResult, NodeLauncher, type NodeLauncherOptions } from "./launcher/launcher.js";
export { RequestLedger, type RequestStatusResult, type StoredRequestEntry } from "./requests/ledger.js";
export { ResourceSampler, type ResourceSamplerOptions } from "./resources/sampler.js";
export { NodeRuntime, type NodeRuntimeOptions } from "./runtime.js";
export { IdentityStore, type NodeIdentity, NodeIdentitySchema } from "./storage/identity.js";
export { assertSafeSegment, createNodePaths, type NodePaths } from "./storage/paths.js";
export { NodeTerminal } from "./terminal/emulator.js";
export { TerminalRecords, type TerminalSessionRecord, TerminalSessionRecordSchema, type TerminalSetupMeta, TerminalSetupMetaSchema } from "./terminal/records.js";
export {
  type ReattachedTerminal,
  SessionTerminals,
  type SessionTerminalsOptions,
  type StartedTerminal,
  type StartTerminalParams,
  type TerminalSessionCallbacks,
} from "./terminal/sessions.js";
export {
  type AttachHandlers,
  type AttachOptions,
  type EndTerminalResult,
  type HerdrCoreEndpointInput,
  type HerdrCoreHostOptions,
  HerdrCoreTerminalHost,
  herdrCoreSocketPath,
  type StartTerminalCommand,
  TERMINAL_HOST_ACCESS_DENIED,
  TERMINAL_HOST_INCOMPATIBLE,
  TERMINAL_HOST_UNAVAILABLE,
  TERMINAL_SESSION_LABEL,
  type TerminalAttachment,
  type TerminalHost,
  type TerminalHostCapabilities,
  TerminalHostError,
  type TerminalHostEvent,
  type TerminalListFilter,
  type TerminalQueryAnswers,
  type TerminalRecord,
} from "./terminal-hosts/index.js";
export {
  decidePendingUpdateOutcome,
  type PendingUpdateRecord,
  PendingUpdateSchema,
  type ReleaseArch,
  type ReleasePlatform,
  releaseAssetPaths,
  type UpdateRequest,
  type UpdateStatusReport,
} from "./update/machine.js";
export { type BinaryProbeResult, NodeUpdater, type NodeUpdaterOptions, type UpdateHubSource } from "./update/updater.js";
export { countGitStatusChanges, type ParsedGitWorktree, parseGitRemote, parseGitWorktreePorcelain } from "./worktrees/git-parse.js";
export { WorktreeOps, type WorktreeOpsOptions } from "./worktrees/ops.js";
export { type RepoEntry, RepoEntrySchema, RepoRegistry } from "./worktrees/repos.js";
export { WorktreeScanner, type WorktreeScannerOptions, worktreeIdOf } from "./worktrees/scanner.js";
