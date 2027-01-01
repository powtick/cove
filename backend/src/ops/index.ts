// The `_cove` contract: every operation with its params, result, errors, permissions and milestone, plus the
// subscriptions, notifications, HTTP entry points and the ABP gateway policy (docs/architecture/api.md).
// The desktop imports it by package name (`@cove/backend/ops`); JSON Schema and Swift are generated from it.
import { METHOD_CATEGORIES } from "@agent-bridge/protocol";
import type * as z from "zod";
import { opMethod } from "./define.js";

import { DEVICE_OPS } from "./device.js";
import { DOMAIN_OPS } from "./domain.js";
import { FS_OPS } from "./fs.js";
import { INBOX_OPS } from "./inbox.js";
import { PLUGIN_OPS } from "./plugin.js";
import { PROVIDER_OPS } from "./provider.js";
import { PUSH_OPS } from "./push.js";
import { REQUEST_OPS } from "./request.js";
import { SESSION_OPS } from "./session.js";
import { TASK_OPS } from "./task.js";
import { TOPIC_OPS } from "./topic.js";
import { WORKTREE_OPS } from "./worktree.js";

export { expandProjectHome, projectLocation, validProjectName } from "../shared/project-path.js";
export { backgroundSummary, backgroundTask, isTaskGroupKind, monitorText, taskLines } from "./background.js";

export const OPS = {
  ...REQUEST_OPS,
  ...SESSION_OPS,
  ...WORKTREE_OPS,
  ...FS_OPS,
  ...DEVICE_OPS,
  ...DOMAIN_OPS,
  ...PROVIDER_OPS,
  ...TASK_OPS,
  ...TOPIC_OPS,
  ...INBOX_OPS,
  ...PLUGIN_OPS,
  ...PUSH_OPS,
} as const;

export type OpName = keyof typeof OPS;
export type OpParams<N extends OpName> = z.input<(typeof OPS)[N]["params"]>;
export type OpResult<N extends OpName> = z.output<(typeof OPS)[N]["result"]>;

/** The `_cove` API version this build speaks: what clients send in `_cove/hello`'s `api`. */
export {
  CODE_BACKOFF_BASE_MS,
  CODE_BACKOFF_MAX_MS,
  CODE_FAILURE_WINDOW_MS,
  CODE_FREE_FAILURES_PER_ADDRESS,
  COVE_API_VERSION,
  DIRECT_BACKOFF_MAX_MS,
  DIRECT_RECHECK_MS,
  DIRECT_STABLE_MS,
  INPUT_RETRY_FIRST_MS,
  INPUT_RETRY_MAX_MS,
  INPUT_RETRY_WINDOW_MS,
  NOTIFY_HEARTBEAT_MS,
  PAIRING_CODE_TTL_MS,
  PRESENCE_REPORT_INTERVAL_MS,
  PRESENCE_SESSIONS_MAX,
  PUSH_ESCALATE_MS,
  READ_TURNS_DEFAULT,
  RELAY_DELAY_MS,
  TASK_PREVIEW_DEFAULT,
  TASK_RECENT_RUNS,
  TASK_RUNNING_MAX,
  TOPIC_NAME_MAX_CHARS,
  TOPIC_REPO_NOTE_MAX_CHARS,
  TOPIC_REPOS_MAX,
} from "../shared/constants.js";
export { DESKTOP_TARGET, DESKTOP_ZIP, releaseUrlPath } from "../shared/release-path.js";
export { agentUnavailableReasons } from "../shared/schemas/device.js";
export { isLoopbackEndpoint, parseHostPort } from "../shared/schemas/network.js";
export { AppleBundleIdSchema, AppleTeamIdSchema, PushBodySchema, PushKindSchema, PushLocationSchema, PushMessageSchema } from "../shared/schemas/push.js";
export { ABP_POLICY, type AbpMethod, type AbpPolicy, isCliAbpMethod, type Stamp } from "./abp-policy.js";
export { agentFileCheck } from "./agent-file-check.js";
export { AGENT_ALIASES, type AgentAliasEntry, agentsInPickerOrder, modelProfile, resolveAgentAlias, TERMINAL_AGENT } from "./agents.js";
export { callTimeoutMs } from "./call-timeout.js";
export { CONNECTION_METHODS, HelloParamsSchema, HelloResultSchema } from "./connection.js";
export { type Caller, COVE_PREFIX, defineOp, type Milestone, OP_NAME_RE, type OpSpec, opMethod, type Scope, SNAKE_NAME_RE, TOPIC_NAMES, type Topic } from "./define.js";
export { domainLabel, domainNameFits, domainTint } from "./domain-name.js";
export * from "./errors.js";
export { AuthInfoSchema, CLIENT_ROUTES, CoveClientInfoSchema, HttpErrorBodySchema, type HttpRoute, type LatestClient, LatestClientSchema, NODE_ROUTES, UploadDoneSchema } from "./http.js";
export { letterText } from "./letter.js";
export { CONNECT_LINK_PREFIX, CONNECT_LINK_SCHEME, CONNECT_LINK_VERSION, type ConnectTarget, ConnectTargetSchema, connectLink, type ParsedConnectLink, parseConnectLink } from "./link.js";
export { configureProvider, includesSecret, keyHint, nativeOptions, providerTable } from "./model-config.js";
export { MODEL_ALIAS_SUFFIXES, modelIdentity } from "./model-identity.js";
export type { ModelProfile } from "./model-profile.js";
export { DEFAULT_MODULES, type HubModule, HubModuleSchema } from "./modules.js";
export {
  ClosingReasonSchema,
  CODE_USED_OPS,
  type CodeUsed,
  CodeUsedSchema,
  NOTIFICATIONS,
  NOTIFY_EVENTS,
  type Posted,
  PostedSchema,
  type SessionLaunchProgress,
  SessionLaunchProgressSchema,
} from "./notifications.js";
export { PROVIDER_EXAMPLES } from "./provider-examples.js";
export { NotifyPrefsSchema } from "./push.js";
export { RequestStateSchema } from "./request.js";
export { SESSION_EVENT_TYPES, SESSION_TAIL_MAX, SESSION_TAIL_TURNS, sessionName, shellSession } from "./session.js";
export * from "./types/index.js";
export { ChangedParamsSchema, hasTopic, TOPICS, type TopicSpec, topicModule, UnwatchParamsSchema, WatchParamsSchema, WatchResultSchema } from "./watch.js";
export { compareWorkspaceOrder, moveWorkspace, workspacePageAfter, workspacePageToken } from "./workspace-order.js";
export { WORKTREE_NAME_WORDS, worktreeNameFor } from "./worktree-names.js";
/** Writes that must settle before a voluntary reconnect. Watches and reads resume normally. */
export const ROUTE_WRITES = new Set([
  ...Object.entries(OPS)
    .filter(([, spec]) => spec.audit)
    .map(([name]) => opMethod(name)),
  ...Object.entries(METHOD_CATEGORIES)
    .filter(([, category]) => category !== "read")
    .map(([name]) => name),
]);
export { DirectRecovery, PendingWrites, raceRoutes } from "./routes.js";
