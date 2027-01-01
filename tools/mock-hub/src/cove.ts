// `_cove/*` connection methods and operation handlers for the mock hub.
// Every op parses params with `OPS[op].params` and validates results with `OPS[op].result`.
import { canonicalJson, interactionOpen, isJsonObject, type JsonValue, type Session, utf8Encode } from "@agent-bridge/protocol";
import {
  ChangedParamsSchema,
  CONNECTION_METHODS,
  type CoveSession,
  type CoveWorkspace,
  checkoutOf,
  compareWorkspaceOrder,
  connectLink,
  type Device,
  domainNameFits,
  HubModuleSchema,
  LatestClientSchema,
  type NewWorktree,
  OPS,
  type OpName,
  PAIRING_CODE_TTL_MS,
  SHARED_CONSTANTS,
  sessionName,
  TERMINAL_AGENT,
  type Topic,
  type Worktree,
  workspacePageAfter,
  workspacePageToken,
} from "@cove/backend/ops";
import * as z from "zod";
import { appendEvent, type ConnectionContext, deliverFirstInput, endSession } from "./abp.js";
import { dispatchExtendedOp } from "./cove-extra.js";
import { dispatchInboxOp, readEnd } from "./inbox.js";
import { preserveAuthAcrossReset } from "./persist.js";
import { mockPluginOps } from "./plugins.js";
import { assertValid, assertValidJson, compareSemver, isoAt, MockError, paginate, personalizeDeviceChange, toJson } from "./protocol.js";
import { applyModel, mockProviderOps, mockSelection, registrationFingerprint } from "./providers.js";
import { applyScenario, createSeedState } from "./seed.js";
import {
  actorOf,
  broadcastSession,
  coveSessionView,
  deviceView,
  type HubListeners,
  type MockSessionRecord,
  type MockState,
  mockAgentConfig,
  type NotifyPrefs,
  nextId,
  nodeHost,
  nowIso,
  requireLaunchAgent,
  sessionCapabilities,
  topicOf,
  withdrawSeen,
} from "./state.js";
import { dispatchTaskOp } from "./tasks.js";
import { fileTarget } from "./topic-homes.js";
import { dispatchTopicOp } from "./topics.js";
import { archivePlace, makeWorktree, rememberBranch, restoreArchive } from "./worktrees.js";

export const MockSetParamsSchema = z.object({
  scenario: z.union([z.string(), z.array(z.string())]).optional(),
  reset: z.boolean().optional(),
  reset_credentials: z.boolean().optional(),
  api_min: z.int().min(1).optional(),
  api_max: z.int().min(1).optional(),
  min_desktop: z.string().min(1).optional(),
  min_ios: z.string().min(1).optional(),
  latest_client: LatestClientSchema.nullable().optional(),
  setup_done: z.boolean().optional(),
  modules: z.array(HubModuleSchema).optional(),
});
export type MockSetParams = z.infer<typeof MockSetParamsSchema>;

/** Applies runtime mock overrides (api range, min client versions, setup_done, modules). */
export function applyMockOverrides(state: MockState, params: MockSetParams): void {
  if (params.api_min !== undefined || params.api_max !== undefined) {
    const min = params.api_min ?? state.apiRange.min;
    const max = params.api_max ?? Math.max(min, state.apiRange.max);
    if (min < 1 || max < min) throw new MockError("invalid_params", `invalid api range ${min}..${max}`);
    state.apiRange = { min, max };
  }
  if (params.min_desktop !== undefined) state.minClient = { ...state.minClient, desktop: params.min_desktop };
  if (params.min_ios !== undefined) state.minClient = { ...state.minClient, ios: params.min_ios };
  if (params.latest_client !== undefined) state.latestClient = params.latest_client ?? undefined;
  if (params.setup_done !== undefined) state.setupDone = params.setup_done;
  if (params.modules !== undefined) state.modules = [...params.modules];
}

export interface WatchEntry {
  topic: Topic;
  key?: string;
  live?: boolean;
}

export interface CoveCallContext {
  readonly clientId: string;
  readonly deviceId: string;
  readonly clientKind: "desktop" | "ios";
  readonly agentSession?: string | undefined;
  readonly caller?: "client" | "cli" | "task";
  readonly conn?: ConnectionContext;
  readonly onWatch?: (entries: WatchEntry[]) => void;
  readonly onUnwatch?: (entries: readonly { topic: Topic; key?: string | undefined }[]) => void;
  readonly onResetState?: (next: MockState) => void;
  /** Registers a callback to run synchronously immediately after the JSON-RPC success frame is sent. */
  readonly onAfterReply?: (fn: () => void) => void;
}

function broadcastDomain(state: MockState, listeners: HubListeners): void {
  const change = state.topicLog.append({ value: state.domain }, "domain");
  listeners.onTopicChange("domain", undefined, change);
}

function broadcastDevice(state: MockState, listeners: HubListeners, device: Device): void {
  // Caller-neutral view; each connection marks its own client and device on the way out (`personalizeDevices`).
  const change = state.topicLog.append({ upserts: [deviceView(device, "", "")] }, "devices");
  listeners.onTopicChange("devices", undefined, change);
}

function broadcastWorkspace(state: MockState, listeners: HubListeners, ws: CoveWorkspace): void {
  const dev = state.devices.get(ws.device);
  if (!dev) return;
  const change = state.topicLog.append({ upserts: [ws] }, "worktrees");
  listeners.onTopicChange("worktrees", undefined, change);
}

/** Handles `_cove/hello`, `_cove/watch`, `_cove/unwatch`, `_cove/_mock/set`, or any `_cove/<op>` in `OPS`. */
export function handleCoveMethod(state: MockState, listeners: HubListeners, ctx: CoveCallContext, bareMethod: string, rawParams: unknown): JsonValue {
  if (bareMethod === "hello") {
    if (ctx.conn && !ctx.conn.abpInitialized) {
      throw new MockError("not_initialized", "call initialize before _cove/hello");
    }
    const parsed = CONNECTION_METHODS.hello.params.safeParse(rawParams ?? {});
    if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
    const { api, client } = parsed.data;
    const supported: number[] = [];
    for (let v = state.apiRange.min; v <= state.apiRange.max; v++) supported.push(v);
    const matching = api.filter((v) => v >= state.apiRange.min && v <= state.apiRange.max).sort((a, b) => b - a);
    const negotiated = matching[0];
    if (negotiated === undefined) {
      throw new MockError("unsupported_version", `hub speaks _cove API ${state.apiRange.min}..${state.apiRange.max}`, { api: supported });
    }
    const minVer = client.kind === "ios" ? state.minClient.ios : state.minClient.desktop;
    if (compareSemver(client.version, minVer) < 0) {
      throw new MockError("client_outdated", `client version ${client.version} < ${minVer}`, { min_version: minVer });
    }
    if (ctx.conn) ctx.conn.coveInitialized = true;
    const { topic_repos_max: _repos, topic_repo_note_max_chars: _notes, ...legacyConstants } = SHARED_CONSTANTS;
    const result = {
      api: negotiated,
      hub: { id: state.domain.hub_id, name: state.domain.name, version: state.domain.hub_version },
      client: { id: ctx.clientId, device: ctx.deviceId },
      modules: [...state.modules],
      server_time: nowIso(state),
      constants: state.scenarios.has("topic-legacy") ? legacyConstants : SHARED_CONSTANTS,
    };
    return assertValid("cove.hello", CONNECTION_METHODS.hello.result, result) as JsonValue;
  }

  if (ctx.conn && (!ctx.conn.abpInitialized || !ctx.conn.coveInitialized)) {
    throw new MockError("not_initialized", "call initialize and _cove/hello first");
  }

  if (bareMethod === "watch") {
    const parsed = CONNECTION_METHODS.watch.params.safeParse(rawParams ?? {});
    if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
    const entries: WatchEntry[] = [];
    const results: { topic: Topic; key?: string; cursor: { epoch: number; seq: number }; reset: boolean }[] = [];
    const immediatePushes: ReturnType<typeof state.topicLog.append>[] = [];

    for (const sub of parsed.data.subscriptions) {
      entries.push({ topic: sub.topic, ...(sub.key === undefined ? {} : { key: sub.key }), ...(sub.live === undefined ? {} : { live: sub.live }) });
      if (sub.topic === "device_resources") {
        const resMap: Record<string, NonNullable<Device["resources"]>> = {};
        for (const dev of state.devices.values()) {
          if (dev.resources) resMap[dev.id] = dev.resources;
        }
        const cursor = state.topicLog.cursor("device_resources");
        results.push({ topic: "device_resources", cursor, reset: false });
        immediatePushes.push(assertValid("cove.changed.device_resources", ChangedParamsSchema, { topic: "device_resources", cursor, value: resMap }));
        continue;
      }
      const caught = state.topicLog.catchUp(sub.topic, sub.key, sub.after);
      results.push({ topic: sub.topic, ...(sub.key === undefined ? {} : { key: sub.key }), cursor: caught.cursor, reset: caught.reset });
      immediatePushes.push(...caught.replay);
    }

    ctx.onWatch?.(entries);
    if (immediatePushes.length > 0 && ctx.conn) {
      const conn = ctx.conn;
      const pushAll = () => {
        for (const ch of immediatePushes) {
          const payload = ch.topic === "devices" ? personalizeDeviceChange(ch, ctx.clientId) : ch;
          conn.sendRpcNotification("_cove/changed", payload as unknown as Record<string, unknown>);
        }
      };
      if (ctx.onAfterReply) ctx.onAfterReply(pushAll);
      else queueMicrotask(pushAll);
    }
    return assertValid("cove.watch", CONNECTION_METHODS.watch.result, { subscriptions: results }) as JsonValue;
  }

  if (bareMethod === "unwatch") {
    const parsed = CONNECTION_METHODS.unwatch.params.safeParse(rawParams ?? {});
    if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
    ctx.onUnwatch?.(parsed.data.subscriptions);
    return {};
  }

  if (bareMethod === "_mock/set") {
    const parsed = MockSetParamsSchema.safeParse(rawParams ?? {});
    if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
    const list = parsed.data.scenario === undefined ? [] : Array.isArray(parsed.data.scenario) ? parsed.data.scenario : [parsed.data.scenario];
    let target = state;
    if (parsed.data.reset && ctx.onResetState) {
      target = createSeedState({
        now: state.now,
        addrs: state.domain.addrs,
        fingerprint: state.domain.fingerprint,
        ...(state.persistDir === undefined ? {} : { persistDir: state.persistDir }),
      });
      if (!parsed.data.reset_credentials) preserveAuthAcrossReset(state, target);
      ctx.onResetState(target);
    }
    for (const s of list) {
      try {
        applyScenario(target, s, listeners);
      } catch (err) {
        throw new MockError("invalid_params", err instanceof Error ? err.message : String(err));
      }
    }
    applyMockOverrides(target, parsed.data);
    broadcastDomain(target, listeners);
    for (const dev of target.devices.values()) broadcastDevice(target, listeners, dev);
    const afterClose = () => {
      if (list.includes("credential-revoked")) {
        listeners.onCloseConnections("credential_revoked");
      }
      if (list.includes("hub-unreachable")) {
        listeners.onCloseConnections("hub_restarting");
      }
    };
    if (ctx.onAfterReply) ctx.onAfterReply(afterClose);
    else afterClose();
    return { scenarios: [...target.scenarios], api: target.apiRange, setup_done: target.setupDone };
  }

  if (!Object.hasOwn(OPS, bareMethod)) {
    throw new MockError("not_found", `unknown _cove operation: ${bareMethod}`);
  }
  const op = bareMethod as OpName;
  const spec = OPS[op];
  if (spec.module !== null && !state.modules.includes(spec.module)) {
    throw new MockError("module_disabled", `the ${spec.module} module is off`, { module: spec.module });
  }
  const caller = ctx.caller ?? "client";
  if (!spec.callers.includes(caller)) {
    throw new MockError("forbidden", `${op} is not allowed for ${caller} callers`);
  }
  const parsed = spec.params.safeParse(rawParams ?? {});
  if (!parsed.success) {
    throw new MockError("invalid_params", "Invalid operation parameters");
  }
  const params = parsed.data as Record<string, unknown>;

  // Enforce `request_id` idempotency on write operations (not `request/get`, which queries by `request_id`).
  const requestId = op !== "request/get" && typeof params.request_id === "string" ? params.request_id : undefined;
  const fingerprint = requestId ? registrationFingerprint(canonicalJson(params as JsonValue)) : "";
  if (requestId) {
    const existing = state.requests.get(requestId);
    if (existing) {
      if (existing.op !== `_cove/${op}` || existing.fingerprint !== fingerprint) {
        throw new MockError("idempotency_mismatch", "request_id reused with different parameters");
      }
      if (existing.state === "done" && spec.secret_result) throw new MockError("result_unknown", "the one-time result was not retained", { request_id: requestId });
      if (existing.state === "done" && existing.result !== undefined) {
        return existing.result;
      }
    }
  }

  const rawResult =
    op.startsWith("provider/") || op.startsWith("model/")
      ? mockProviderOps(state, listeners, op, params)
      : op.startsWith("plugin/")
        ? mockPluginOps(state, listeners, op, params)
        : dispatchOp(state, listeners, ctx, op, params);
  const validated = assertValidJson(`ops.result(${op})`, spec.result, rawResult);

  if (requestId) {
    state.requests.set(requestId, {
      request_id: requestId,
      caller: ctx.clientId,
      op: `_cove/${op}`,
      fingerprint,
      state: "done",
      ...(spec.secret_result ? {} : { result: validated }),
    });
  }
  return validated;
}

function nameTaken(state: MockState, name: string): boolean {
  return state.sessions.has(name) || [...state.sessions.values()].some((rec) => !rec.archived_at && sessionName(rec.session.ext) === name);
}

function dispatchOp(state: MockState, listeners: HubListeners, ctx: CoveCallContext, op: OpName, params: Record<string, unknown>): unknown {
  switch (op) {
    case "request/get": {
      const rec = state.requests.get(String(params.request_id));
      if (!rec) throw new MockError("not_found", "request not found");
      return {
        state: rec.state,
        op: rec.op,
        ...(rec.result === undefined ? {} : { result: rec.result }),
        ...(rec.error === undefined ? {} : { error: rec.error }),
      };
    }

    case "session/list": {
      const archived = params.archived === true && !params.include_archived;
      const actor = actorOf(ctx);
      if (params.by === "me" && actor.kind !== "agent") throw new MockError("invalid_params", "me requires a calling session");
      const by = params.by === "me" && actor.kind === "agent" ? actor.session : params.by;
      const query = typeof params.query === "string" ? params.query.trim().toLowerCase() : "";
      const deviceFilter = typeof params.device === "string" ? params.device : undefined;
      const visible: CoveSession[] = [];
      for (const rec of state.sessions.values()) {
        if (params.session !== undefined && params.session !== rec.id) continue;
        if (rec.purpose === "agent_setup") continue;
        if (params.agents_only && rec.session.agent.id === TERMINAL_AGENT) continue;
        if (!params.include_archived && archived !== Boolean(rec.archived_at)) continue;
        if (by !== undefined && (rec.created_by.kind !== "agent" || rec.created_by.session !== by)) continue;
        if (deviceFilter && rec.device !== deviceFilter) continue;
        if (params.topic !== undefined && rec.topic !== params.topic) continue;
        const view = coveSessionView(rec);
        if (query) {
          const devName = state.devices.get(rec.device)?.name ?? "";
          const hay = [view.summary.title ?? "", view.summary.workspace?.name ?? "", view.summary.workspace?.branch ?? "", devName].join(" ").toLowerCase();
          if (!hay.includes(query)) continue;
        }
        visible.push(view);
      }
      visible.sort((a, b) => {
        if (params.recent) return b.summary.last_activity_at.localeCompare(a.summary.last_activity_at) || b.summary.id.localeCompare(a.summary.id);
        if (archived) {
          const ta = a.archived_at ?? "";
          const tb = b.archived_at ?? "";
          if (ta !== tb) return ta < tb ? 1 : -1;
          return a.summary.id < b.summary.id ? 1 : -1;
        }
        if (a.opened_at !== b.opened_at) return a.opened_at < b.opened_at ? -1 : 1;
        return a.summary.id < b.summary.id ? -1 : 1;
      });
      const paged = paginate(visible, params.after as string | undefined, params.limit as number | undefined);
      const includeCursor = params.after === undefined && query === "";
      return includeCursor ? { ...paged, cursor: state.topicLog.cursor("sessions") } : paged;
    }

    case "session/create": {
      const name = typeof params.name === "string" ? params.name : undefined;
      const agentId = String(params.agent);
      const serviceId = typeof params.service === "string" ? params.service : undefined;
      const { device, agentInfo } = requireLaunchAgent(state, String(params.device), agentId, serviceId !== undefined);
      if (name !== undefined && nameTaken(state, name)) throw new MockError("name_taken", "session name already in use");
      const selection = mockSelection(state, agentId, serviceId ?? null, params.config as { model?: string; effort?: string });

      const place = params.place as { worktree?: string; workspace?: string; new_worktree?: NewWorktree };
      let ws: CoveWorkspace | undefined;
      let wt: Worktree | undefined;
      let createdWt: Worktree | undefined;

      if (place.worktree) {
        for (const w of state.workspaces.values()) {
          const found = w.worktrees.find((x) => x.id === place.worktree);
          if (found) {
            ws = w;
            wt = found;
            break;
          }
        }
        if (!ws || !wt) throw new MockError("not_found", `worktree ${place.worktree} not found`);
      } else if (place.new_worktree) {
        const { workspace, ...wanted } = place.new_worktree;
        ws = state.workspaces.get(workspace);
        if (!ws) throw new MockError("not_found", `workspace ${workspace} not found`);
        createdWt = makeWorktree(state, ws, wanted, String(params.request_id), 1);
        wt = createdWt;
        broadcastWorkspace(state, listeners, ws);
      } else if (place.workspace) {
        ws = state.workspaces.get(place.workspace);
        if (!ws) throw new MockError("not_found", `workspace ${place.workspace} not found`);
        wt = ws.worktrees[0];
      }

      if (!ws) throw new MockError("invalid_params", "place did not resolve a workspace");

      const now = nowIso(state);
      const id = nextId(state, "0190a8f4");
      const actor = actorOf(ctx);
      const launchConfig = mockAgentConfig(agentId);
      const selected = params.config as Record<string, string> | undefined;
      const config = launchConfig.map((opt) => (selected?.[opt.id] === undefined ? opt : { ...opt, value: selected[opt.id]!, value_source: "launch" }));
      const terminalOnly = launchConfig.length === 0;
      const firstInput = params.first_input as { input_id: string; parts: { type: "text"; text: string }[] } | undefined;
      const firstText = firstInput?.parts.find((p) => p.type === "text")?.text;
      const title = firstText ? firstText.slice(0, 60) : terminalOnly ? "zsh" : `New ${agentInfo.name} session`;

      const session: Session = {
        id,
        host: nodeHost(device),
        agent: { id: agentInfo.agent, name: agentInfo.name, ...(agentInfo.version ? { version: agentInfo.version } : {}), support: "supported" },
        source: "terminal",
        workspace: {
          id: ws.id,
          name: ws.name,
          ...(ws.repo ? { repo: ws.repo } : {}),
          ...(wt?.branch ? { branch: wt.branch } : {}),
          ...(wt ? { worktree: { id: wt.id, name: wt.name, primary: wt.main } } : {}),
          ...(typeof params.subdir === "string" ? { subdir: params.subdir } : {}),
        },
        title,
        title_source: "auto",
        origin: { kind: "new" },
        run: { id: `run-${id}`, started_at: now, writable: true },
        state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook", record: terminalOnly ? "none" : "following" },
        resumable: true,
        capabilities: sessionCapabilities(terminalOnly),
        ...(config.length > 0 && { config }),
        created_at: now,
        updated_at: now,
        last_activity_at: now,
        ext: {
          _cove: toJson({
            created_by: actor,
            checkout: checkoutOf(ws.id, ws.path, wt),
            ...(name === undefined ? {} : { name }),
            ...(wt ? { worktree: wt.id } : {}),
            ...(serviceId ? { service: serviceId } : {}),
          }),
        },
      };

      const rec: MockSessionRecord = {
        id,
        device: device.id,
        created_by: actor,
        ...topicOf(state, actor),
        ...(ws.home_topic && { home_topic: ws.home_topic, ...(ws.home_name && { home_name: ws.home_name }) }),
        ...(serviceId ? { service: serviceId } : {}),
        ...(wt ? { worktree: { id: wt.id, path: wt.path, ...(wt.branch ? { branch: wt.branch } : {}) } } : {}),
        ...(typeof params.subdir === "string" ? { subdir: params.subdir } : {}),
        branch_gone: false,
        opened_at: now,
        seen_at: now,
        session,
        epoch: 1,
        seq: 1,
        events: [],
        turns: [],
        items: [],
        interactions: [],
        inputs: [],
        fullContent: new Map(),
        terminal: { cols: 100, rows: 30, scrollback: utf8Encode(`${device.name}:${wt?.path ?? ws.path}\r\n> `) },
        previews: new Map(),
      };
      applyModel(rec, selection);
      state.sessions.set(id, rec);
      broadcastSession(state, listeners, rec);

      const delivery = deliverFirstInput(state, listeners, rec, firstInput, actor);
      return {
        session: rec.session,
        ...delivery,
        ...(createdWt ? { worktree: createdWt } : {}),
      };
    }

    case "session/resume_preview": {
      const rec = state.sessions.get(String(params.session));
      if (!rec) throw new MockError("not_found", "session not found");
      if (!rec.archived_at) throw new MockError("already_live", "session is already live");
      const dev = state.devices.get(rec.device);
      const { needs } = archivePlace(state, rec);
      return {
        needs,
        ...(needs !== "ready" && rec.worktree?.branch ? { branch: rec.worktree.branch } : {}),
        device_online: Boolean(dev?.node?.online),
        service_removed: (rec.service !== undefined && state.removedServices.has(rec.service)) || (rec.model_id !== undefined && !state.models.has(rec.model_id)),
      };
    }

    case "session/resume": {
      const rec = state.sessions.get(String(params.session));
      if (!rec) throw new MockError("not_found", "session not found");
      if (!rec.archived_at) throw new MockError("not_resumable", "session is already live");
      const oldName = sessionName(rec.session.ext);
      const droppedName = rec.archived_at && oldName !== undefined && nameTaken(state, oldName) ? oldName : undefined;
      const nextSvc = params.service as string | null | undefined;
      const provider = nextSvc === undefined ? (rec.service ?? null) : nextSvc;
      requireLaunchAgent(state, rec.device, rec.session.agent.id, provider !== null);
      const config = params.config as { model?: string; effort?: string } | undefined;
      const oldStamp = rec.session.ext?._cove;
      const keep = provider === rec.service && !config?.model;
      const effort = config?.effort ?? (keep && isJsonObject(oldStamp) && typeof oldStamp.effort === "string" ? oldStamp.effort : undefined);
      const selection = mockSelection(state, rec.session.agent.id, provider, { ...config, ...(effort ? { effort } : {}) }, keep ? rec.model_id : undefined);
      restoreArchive(state, listeners, rec, params.location);
      applyModel(rec, selection);
      const now = nowIso(state);
      delete rec.archived_at;
      rec.branch_gone = false;
      rec.opened_at = now;
      rec.session = {
        ...rec.session,
        run: { id: `run-${rec.id}-${state.nextSeq}`, started_at: now, writable: true },
        state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook" },
        updated_at: now,
      };
      delete rec.session.archived_at;
      const stamp = rec.session.ext?._cove;
      if (droppedName !== undefined && isJsonObject(stamp)) {
        const { name: _name, ...rest } = stamp;
        rec.session.ext = { ...rec.session.ext, _cove: rest };
      }
      broadcastSession(state, listeners, rec);
      const delivery = deliverFirstInput(state, listeners, rec, params.first_input, actorOf(ctx));
      return {
        session: rec.session,
        ...(droppedName === undefined ? {} : { dropped_name: droppedName }),
        ...delivery,
      };
    }

    case "session/mark_seen": {
      const rec = state.sessions.get(String(params.session));
      if (!rec) throw new MockError("not_found", "session not found");
      const seenAt = String(params.seen_at);
      if (rec.seen_at === undefined || seenAt > rec.seen_at) {
        rec.seen_at = seenAt;
        broadcastSession(state, listeners, rec);
      }
      withdrawSeen(state, listeners, rec.id);
      readEnd(state, listeners, rec.id, seenAt);
      return {};
    }

    case "worktree/list": {
      const deviceFilter = typeof params.device === "string" ? params.device : undefined;
      const items = [...state.workspaces.values()].filter((ws) => (deviceFilter === undefined || ws.device === deviceFilter) && state.devices.has(ws.device));
      const after = workspacePageAfter(params.after as string | undefined);
      if (after === null) throw new MockError("invalid_params", "invalid workspace cursor");
      const limit = (params.limit as number | undefined) ?? SHARED_CONSTANTS.page_default_limit;
      const ordered = items.filter((ws) => after === undefined || compareWorkspaceOrder(ws, after) > 0).sort(compareWorkspaceOrder);
      const page = ordered.slice(0, limit);
      const last = page.at(-1);
      return { items: page, ...(last && ordered.length > limit && { next: workspacePageToken(last.device, last.position) }), cursor: state.topicLog.cursor("worktrees") };
    }

    case "worktree/create": {
      const ws = state.workspaces.get(String(params.workspace));
      if (!ws) throw new MockError("not_found", "workspace not found");
      const dev = state.devices.get(ws.device);
      if (!dev) throw new MockError("not_found", "device not found");
      if (dev.node && !dev.node.online) throw new MockError("host_unreachable", "device node is offline");
      const { workspace: _workspace, request_id, ...wanted } = OPS["worktree/create"].params.parse(params);
      const worktree = makeWorktree(state, ws, wanted, request_id, 0);
      broadcastWorkspace(state, listeners, ws);
      return { worktree };
    }

    case "worktree/remove": {
      const wtId = String(params.worktree);
      for (const ws of state.workspaces.values()) {
        const idx = ws.worktrees.findIndex((w) => w.id === wtId);
        if (idx < 0) continue;
        const wt = ws.worktrees[idx]!;
        const dev = state.devices.get(ws.device);
        if (!dev) throw new MockError("not_found", "device not found");
        if (dev.node && !dev.node.online) throw new MockError("host_unreachable", "device node is offline");
        if (wt.main) throw new MockError("is_main_worktree", "cannot remove main worktree");
        if (wt.live_sessions > 0) throw new MockError("worktree_has_sessions", "worktree has live sessions", { sessions: wt.live_sessions });
        if ((wt.uncommitted ?? 0) > 0 && params.force !== true) {
          throw new MockError("uncommitted_changes", "worktree has uncommitted changes", { files: wt.uncommitted ?? 0 });
        }
        if (wt.branch) rememberBranch(state, ws, wt.branch);
        ws.worktrees.splice(idx, 1);
        broadcastWorkspace(state, listeners, ws);
        return {};
      }
      throw new MockError("not_found", "worktree not found");
    }

    case "fs/search": {
      const rec = fileTarget(state, String(params.session));
      const dev = state.devices.get(rec.device);
      if (dev?.node && !dev.node.online) throw new MockError("host_unreachable", "device node is offline");
      const q = String(params.query).toLowerCase();
      const limit = (params.limit as number | undefined) ?? SHARED_CONSTANTS.fs_search_default_limit;
      const items = [...state.fs.values()]
        .filter((e) => (!rec.root || e.path.startsWith(rec.root + "/")) && e.kind !== "link" && e.path.toLowerCase().includes(q))
        .slice(0, limit)
        .map((e) => ({ path: e.path, kind: e.kind as "file" | "dir" }));
      return { items };
    }

    case "device/list": {
      const items = [...state.devices.values()].map((d) => deviceView(d, ctx.clientId, ctx.deviceId));
      return { ...paginate(items, params.after as string | undefined, params.limit as number | undefined), cursor: state.topicLog.cursor("devices") };
    }

    case "device/get": {
      const dev = state.devices.get(String(params.device));
      if (!dev) throw new MockError("not_found", "device not found");
      return { device: deviceView(dev, ctx.clientId, ctx.deviceId) };
    }

    case "device/rename": {
      const dev = state.devices.get(String(params.device));
      if (!dev) throw new MockError("not_found", "device not found");
      if (dev.version !== Number(params.version)) {
        throw new MockError("conflict", "device version mismatch", { current: deviceView(dev, ctx.clientId, ctx.deviceId) as unknown as JsonValue });
      }
      const nextName = String(params.name).trim();
      for (const other of state.devices.values()) {
        if (other.id !== dev.id && other.name.toLowerCase() === nextName.toLowerCase()) {
          throw new MockError("name_taken", `device name ${nextName} is already taken`);
        }
      }
      dev.name = nextName;
      dev.version += 1;
      broadcastDevice(state, listeners, dev);
      return { device: deviceView(dev, ctx.clientId, ctx.deviceId) };
    }

    case "client/revoke": {
      const targetId = String(params.client);
      if (targetId === ctx.clientId) throw new MockError("is_current_client", "use POST /auth/logout to sign out the current client");
      for (const dev of state.devices.values()) {
        const idx = dev.clients.findIndex((c) => c.id === targetId);
        if (idx < 0) continue;
        dev.clients.splice(idx, 1);
        dev.version += 1;
        for (const cred of state.credentials.values()) {
          if (cred.clientId === targetId) cred.revoked = true;
        }
        state.persistAuth?.();
        listeners.onCloseClientConnections(targetId, "credential_revoked");
        broadcastDevice(state, listeners, dev);
        return {};
      }
      throw new MockError("not_found", "client not found");
    }

    case "client/create_pairing": {
      const code = `cvt_mock_${nextId(state, "0190a8c9").slice(-12)}`;
      const expiresAtMs = state.now() + PAIRING_CODE_TTL_MS;
      state.pairingCodes.set(code, { code, expiresAtMs, used: false });
      return {
        code,
        link: connectLink({ hub_id: state.domain.hub_id, addrs: state.domain.addrs, fingerprint: state.domain.fingerprint, code }),
        expires_at: isoAt(expiresAtMs),
      };
    }

    case "domain/get":
      return { domain: state.domain, cursor: state.topicLog.cursor("domain") };

    case "domain/rename": {
      const name = String(params.name).trim();
      if (!domainNameFits(name)) throw new MockError("name_too_long");
      state.domain = { ...state.domain, name };
      broadcastDomain(state, listeners);
      return { domain: state.domain };
    }

    case "domain/set_logo": {
      const { logo: _old, ...rest } = state.domain;
      state.domain = { ...rest, ...(params.logo !== undefined && { logo: String(params.logo) }) };
      broadcastDomain(state, listeners);
      return { domain: state.domain };
    }

    case "domain/update_settings": {
      const key = params.key as "backup" | "connection" | "automations";
      const current = state.domain.settings[key];
      if (current?.version !== Number(params.version)) {
        throw new MockError("conflict", "settings version mismatch", { current: current as unknown as JsonValue });
      }
      state.domain = {
        ...state.domain,
        settings: {
          ...state.domain.settings,
          [key]: { value: params.value, version: current.version + 1 },
        } as typeof state.domain.settings,
      };
      broadcastDomain(state, listeners);
      return { domain: state.domain };
    }

    case "backup/run": {
      if (state.domain.backup.running) throw new MockError("backup_in_progress", "backup is already running");
      state.domain = {
        ...state.domain,
        backup: { running: false, last: { at: nowIso(state), ok: true, size_bytes: 20_480_000 } },
      };
      broadcastDomain(state, listeners);
      return { domain: state.domain };
    }

    case "client/notify_prefs":
      return { prefs: { ...state.notifyPrefs } };

    case "client/set_notify_prefs": {
      const prefs = params.prefs as NotifyPrefs;
      state.notifyPrefs = { ...prefs };
      return { prefs };
    }

    // The check is over at once and finds nothing newer than the scenario has.
    case "update/check": {
      const { check_error: _failed, ...update } = state.domain.update;
      state.domain = { ...state.domain, update };
      broadcastDomain(state, listeners);
      return { domain: state.domain };
    }

    case "update/start": {
      const available = state.domain.update.available?.version;
      if (!available) throw new MockError("no_update_available", "no update available");
      if (state.domain.update.round?.state === "running") throw new MockError("update_in_progress", "update already running");
      if (available !== params.version) throw new MockError("version_changed", "available version changed", { available });
      const onlineNodes = [...state.devices.values()].filter((d) => d.node?.online);
      const now = nowIso(state);
      const round = {
        id: nextId(state, "0190a8f1"),
        version: available,
        state: "done" as const,
        hub: "done" as const,
        total: onlineNodes.length,
        done: onlineNodes.length,
        failed: 0,
        started_at: now,
        finished_at: now,
      };
      state.domain = { ...state.domain, hub_version: available, update: { round } };
      for (const dev of onlineNodes) {
        if (dev.hub) dev.hub = { ...dev.hub, version: available };
        if (dev.node) dev.node = { ...dev.node, version: available, update: "done" };
        dev.version += 1;
        broadcastDevice(state, listeners, dev);
      }
      broadcastDomain(state, listeners);
      return { round };
    }

    case "update/retry": {
      const targetVersion = state.domain.update.round?.version ?? state.domain.update.available?.version;
      if (!targetVersion) throw new MockError("no_update_available", "no update to retry");
      if (state.domain.update.round?.state === "running") throw new MockError("update_in_progress", "update already running");
      const onlineNodes = [...state.devices.values()].filter((d) => d.node?.online);
      const now = nowIso(state);
      const round = {
        id: nextId(state, "0190a8f1"),
        version: targetVersion,
        state: "done" as const,
        ...(state.domain.hub_version === targetVersion ? {} : { hub: "done" as const }),
        total: onlineNodes.length,
        done: onlineNodes.length,
        failed: 0,
        started_at: now,
        finished_at: now,
      };
      state.domain = { ...state.domain, hub_version: targetVersion, update: { round } };
      for (const dev of onlineNodes) {
        if (dev.hub) dev.hub = { ...dev.hub, version: targetVersion };
        if (dev.node) dev.node = { ...dev.node, version: targetVersion, update: "done" };
        dev.version += 1;
        broadcastDevice(state, listeners, dev);
      }
      broadcastDomain(state, listeners);
      return { round };
    }

    case "node/remove": {
      const dev = state.devices.get(String(params.device));
      if (!dev) throw new MockError("not_found", "device not found");
      if (dev.is_hub) throw new MockError("is_hub_device", "cannot remove node on hub device");
      let ended = 0;
      const now = nowIso(state);
      for (const rec of state.sessions.values()) {
        if (rec.device === dev.id && !rec.archived_at) {
          // Closed as if the agent exited: unanswered cards are cancelled (nobody answered).
          for (const interaction of rec.interactions) {
            if (!interactionOpen(interaction.state)) continue;
            interaction.state = "cancelled";
            interaction.rev += 1;
            interaction.answerable = [];
            interaction.resolution = { outcome: "cancelled", by: { route: "agent" }, default: true, at: now };
            appendEvent(listeners, rec, { type: "interaction_updated", interaction });
          }
          rec.archived_at = now;
          rec.session = { ...rec.session, archived_at: now, state: { presence: "exited", activity: "idle", since: now, fresh: true } };
          delete rec.session.run;
          ended += 1;
          broadcastSession(state, listeners, rec);
        }
      }
      delete dev.node;
      delete dev.resources;
      dev.online = dev.clients.some((c) => c.online);
      dev.version += 1;
      broadcastDevice(state, listeners, dev);
      return { ended_sessions: ended };
    }

    default: {
      const task = dispatchTaskOp({ state, listeners, ctx }, op, params);
      if (task) return task.result;
      const topic = dispatchTopicOp(
        {
          state,
          listeners,
          progress: (request_id, bytes, total_bytes) => ctx.conn?.sendRpcNotification("_cove/session/launch_progress", { request_id, stage: "creating_session", copy: { bytes, total_bytes } }),
          openSession: (create) => OPS["session/create"].result.parse(dispatchOp(state, listeners, ctx, "session/create", create)),
          closeSession: (session) => endSession(state, listeners, session),
        },
        op,
        params,
      );
      if (topic) return topic.result;
      const inbox = dispatchInboxOp({ state, listeners }, op, params);
      if (inbox) return inbox.result;
      const extended = dispatchExtendedOp(state, listeners, ctx, op, params);
      if (extended.handled) return extended.result;
      throw new MockError("internal", `unhandled operation ${op}`);
    }
  }
}
