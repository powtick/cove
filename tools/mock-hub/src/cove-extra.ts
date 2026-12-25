import { mockSelection } from "./providers.js";
// Extended `_cove/*` operation handlers (M3, M4, M6): file panel, agent install/login, model services,
// scheduled tasks, push/presence, audit & doctor.

import { createHash } from "node:crypto";
import { type Cursor, type JsonValue, knownItemBody, type Session, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import {
  agentFileCheck,
  backgroundTask,
  type CoveTask,
  type Device,
  isTaskGroupKind,
  monitorText,
  type OpName,
  READ_TURNS_DEFAULT,
  type Rule,
  SHARED_CONSTANTS,
  scheduleOf,
  type TaskAction,
  type TaskRun,
  type TaskTrigger,
  taskLines,
} from "@cove/backend/ops";

import type { CoveCallContext } from "./cove.js";
import { isoAt, MockError, paginate, toJson } from "./protocol.js";
import { computeNextRuns } from "./schedule.js";
import { MOCK_ADDRESS } from "./seed.js";
import {
  actorOf,
  coveSessionView,
  deviceView,
  type HubListeners,
  type MockSessionRecord,
  type MockState,
  nextId,
  nodeHost,
  nowIso,
  requireOnlineNode,
  sessionCapabilities,
  sessionOf,
  TEN_MINUTES_MS,
  withdrawSeen,
} from "./state.js";
import { branchesOf, changeProjects, registerProject } from "./worktrees.js";

const SECRET_PATH_PARTS = ["/.ssh", "/.aws", "/.gnupg", "/.cove/node", "/.claude", "/.codex", "private-link"];
const WRITABLE_PREFIXES = ["/home/dev", "/srv/dev", "/fixture/home"];

function isSecretPath(path: string): boolean {
  return SECRET_PATH_PARTS.some((part) => path === part || path.includes(part));
}

function isWritablePath(path: string): boolean {
  return WRITABLE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hasNulByte(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8 * 1024);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function broadcastDevice(state: MockState, listeners: HubListeners, device: Device): void {
  // Caller-neutral view; each connection marks its own client and device on the way out.
  const change = state.topicLog.append({ upserts: [deviceView(device, "", "")] }, "devices");
  listeners.onTopicChange("devices", undefined, change);
}

/** The setup terminal `rec` was closed: its agent reports the setup as finished. */
export function finishAgentSetup(state: MockState, listeners: HubListeners, rec: MockSessionRecord): void {
  const device = state.devices.get(rec.device);
  const agent = device?.node?.agents.find((a) => a.setup?.session === rec.id);
  if (device === undefined || agent === undefined) return;
  delete agent.setup;
  agent.finished_setup = { session: rec.id };
  device.version += 1;
  broadcastDevice(state, listeners, device);
}

function broadcastTask(state: MockState, listeners: HubListeners, payload: { upserts?: CoveTask[]; removes?: string[] }): void {
  const change = state.topicLog.append(payload, "tasks");
  listeners.onTopicChange("tasks", undefined, change);
}

/** Deterministic upcoming run timestamps from a rule in its IANA time zone (never reads real clock). */
function previewRuns(state: MockState, rule: Rule, timezone: string, count: number): string[] {
  return computeNextRuns(state.now(), rule, timezone, count);
}

function upcomingRuns(state: MockState, triggers: readonly TaskTrigger[], count: number): string[] {
  const schedule = scheduleOf(triggers);
  return schedule === undefined ? [] : previewRuns(state, schedule.rule, schedule.timezone, count);
}

/** The session a request names; every mock handler answers `not_found` for an unknown one. */
function requireSession(state: MockState, sessionId: string): MockSessionRecord {
  const rec = state.sessions.get(sessionId);
  if (!rec) throw new MockError("not_found", `session ${sessionId} not found`);
  return rec;
}

/** Dispatches M7/M2b/M3/M4/M6 `_cove/*` operations. Returns `{ handled: false }` if not owned here. */
export function dispatchExtendedOp(
  state: MockState,
  listeners: HubListeners,
  ctx: CoveCallContext,
  op: OpName,
  params: Record<string, unknown>,
): { handled: true; result: unknown } | { handled: false } {
  switch (op) {
    case "session/switch_service": {
      const rec = sessionOf(state, String(params.session));
      if (rec.archived_at) throw new MockError("archived", "cannot switch service on an archived session");
      const service = params.service as string | null;
      const pending = { service, ...(typeof params.effort === "string" ? { effort: params.effort } : {}), ...(typeof params.model === "string" ? { model: params.model } : {}) };
      const selected = mockSelection(state, rec.session.agent.id, service, pending);
      rec.pending_switch = selected.service ? { service, model: selected.model!, ...(selected.effort ? { effort: selected.effort } : {}) } : pending;
      if (selected.service !== null) rec.pending_model_id = selected.model_id;
      else delete rec.pending_model_id;
      const change = state.topicLog.append({ upserts: [coveSessionView(rec)] }, "sessions");
      listeners.onTopicChange("sessions", undefined, change);
      return { handled: true, result: { pending } };
    }

    case "session/switch_history": {
      const rec = sessionOf(state, String(params.session));
      return { handled: true, result: paginate(rec.switches ?? [], params.after as string | undefined, params.limit as number | undefined) };
    }

    case "session/ops": {
      const rec = sessionOf(state, String(params.session));
      const items = state.audit.filter((a) => a.session === rec.id).map((a) => ({ id: a.id, at: a.at, actor: a.actor, method: a.op }));
      return { handled: true, result: paginate(items, params.after as string | undefined, params.limit as number | undefined) };
    }

    case "session/events": {
      const replay = state.topicLog.eventsSince(params.cursor as Cursor | undefined);
      const changes = replay.replay.slice(0, Number(params.limit ?? SHARED_CONSTANTS.page_default_limit));
      const wanted = Array.isArray(params.sessions) ? new Set(params.sessions) : undefined;
      const items = wanted ? changes.filter((change) => wanted.has(change.session)) : changes;
      return { handled: true, result: { items, cursor: changes.at(-1)?.cursor ?? replay.cursor, reset: replay.reset, more: changes.length < replay.replay.length } };
    }
    case "session/get": {
      const rec = requireSession(state, String(params.session));
      return {
        handled: true,
        result: {
          session: rec.session,
          cursor: { epoch: rec.epoch, seq: rec.seq },
          inputs: rec.inputs.filter((i) => ["queued", "sending", "unknown"].includes(i.state)),
          interactions: rec.interactions.filter((i) => ["pending", "resolving"].includes(i.state)),
          status: rec.status,
        },
      };
    }
    case "session/keys": {
      const rec = requireSession(state, String(params.session));
      if (rec.archived_at) throw new MockError("archived", "session is archived");
      requireOnlineNode(state, rec.device);
      return { handled: true, result: {} };
    }
    case "session/task_output":
    case "session/monitor_events": {
      const rec = requireSession(state, String(params.session));
      const task = backgroundTask(rec.session.state, String(params.task));
      const after = params.after as string | undefined;
      const limit = params.limit as number | undefined;
      if (task && op === "session/task_output" && isTaskGroupKind(task.kind)) {
        const lines = taskLines(
          task,
          rec.items.find((i) => i.id === task.tool_call),
        );
        return { handled: true, result: paginate(lines, after, limit) };
      }
      if (task && op === "session/monitor_events" && task.kind === "monitor") {
        const events = rec.items
          .flatMap((item) => {
            const body = knownItemBody(item.body);
            return body?.type === "background_event" && body.kind === "monitor" && body.task === task.id && body.seq
              ? [{ id: item.id, at: item.created_at, seq: body.seq, text: monitorText(body.text) }]
              : [];
          })
          .reverse();
        const items = !events.length && task.last_event_text ? [{ at: task.last_event_at, text: monitorText(task.last_event_text) }] : events;
        return { handled: true, result: paginate(items, after, limit) };
      }
      throw new MockError("unknown_task", "No such background item.");
    }
    case "session/read": {
      const rec = requireSession(state, String(params.session));
      const readTurns = (turns: typeof rec.turns) => {
        const ids = new Set(turns.map((turn) => turn.id));
        const items = rec.items.filter((item) => ids.has(item.turn)).sort((a, b) => a.pos - b.pos);
        const users = (turn: string) =>
          items.flatMap((item) => {
            const body = knownItemBody(item.body);
            return item.turn === turn && body?.type === "user_message" ? [body.text] : [];
          });
        const replies = (turn: string) =>
          items.flatMap((item) => {
            const body = knownItemBody(item.body);
            return item.turn === turn && body?.type === "agent_message" ? [body] : [];
          });
        return turns.map((turn) => ({ id: turn.id, user: users(turn.id), replies: replies(turn.id) }));
      };
      const result: Record<string, unknown> = { session: rec.id, turns: [] };
      if (params.latest === true) {
        const answered = readTurns(rec.turns);
        let newest = answered.at(-1);
        while (newest !== undefined && newest.replies.length === 0) {
          answered.pop();
          newest = answered.at(-1);
        }
        if (newest !== undefined) {
          let final = newest.replies.at(-1);
          for (const candidate of newest.replies) if (candidate.phase === "final") final = candidate;
          if (final !== undefined) result.turns = [{ id: newest.id, user: newest.user, replies: [final.text] }];
        }
      } else {
        const count = typeof params.turns === "number" ? params.turns : READ_TURNS_DEFAULT;
        result.turns = readTurns(rec.turns.slice(-count)).map(({ id, user, replies }) => ({ id, user, replies: replies.map((reply) => reply.text) }));
      }
      if (params.screen === true) {
        const text = utf8Decode(rec.terminal.scrollback);
        result.screen = { cols: rec.terminal.cols, rows: rec.terminal.rows, lines: text.split("\n").slice(-rec.terminal.rows) };
      }
      return { handled: true, result };
    }

    case "repo/add": {
      const dev = requireOnlineNode(state, String(params.device));
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      return { handled: true, result: { workspace: registerProject(state, listeners, dev.id, path) } };
    }

    case "repo/remove":
    case "repo/move": {
      changeProjects(state, listeners, op, String(params.workspace), params.before as string | undefined);
      return { handled: true, result: {} };
    }

    case "repo/branches": {
      const ws = state.workspaces.get(String(params.workspace));
      if (!ws) throw new MockError("not_found", "workspace not found");
      if (ws.kind !== "git") throw new MockError("not_a_repo", "not a git repository");
      requireOnlineNode(state, ws.device);
      const query = typeof params.query === "string" ? params.query.toLowerCase() : undefined;
      const branches = branchesOf(state, ws).filter((branch) => query === undefined || branch.name.toLowerCase().includes(query));
      return { handled: true, result: paginate(branches, params.after as string | undefined, params.limit as number | undefined) };
    }

    case "fs/browse": {
      requireOnlineNode(state, String(params.device));
      const basePath = typeof params.path === "string" && params.path.length > 0 ? params.path : "/home/dev";
      if (isSecretPath(basePath)) throw new MockError("path_denied", "secret path is denied");
      const prefix = basePath.endsWith("/") ? basePath : `${basePath}/`;
      const registered = new Map([...state.workspaces.values()].filter((ws) => ws.device === params.device).map((ws) => [ws.path, ws]));
      const dirs = new Map<string, { name: string; is_repo: boolean; workspace?: string }>();
      for (const entry of state.fs.values()) {
        if (!entry.path.startsWith(prefix)) continue;
        const rest = entry.path.slice(prefix.length);
        const seg = rest.split("/")[0];
        if (!seg) continue;
        const full = `${prefix}${seg}`;
        const isDir = rest.includes("/") || entry.kind === "dir";
        if (!isDir) continue;
        const project = registered.get(full);
        const isRepo = state.fs.get(full)?.branches !== undefined || project?.kind === "git";
        dirs.set(seg, { name: seg, is_repo: isRepo, ...(project && { workspace: project.id }) });
      }
      return {
        handled: true,
        result: {
          path: basePath,
          workspace: registered.get(basePath)?.id,
          ...paginate(
            [...dirs.values()].sort((a, b) => a.name.localeCompare(b.name)),
            params.after as string | undefined,
            params.limit as number | undefined,
          ),
        },
      };
    }

    case "fs/list": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const dir = String(params.path);
      if (isSecretPath(dir)) throw new MockError("path_denied", "secret path is denied");
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      const known = [...state.workspaces.values(), ...[...state.sessions.values()].map((s) => s.worktree)].some((place) => place?.path === dir);
      if (!known && state.fs.get(dir)?.kind !== "dir" && ![...state.fs.keys()].some((path) => path.startsWith(prefix))) throw new MockError("not_found", "directory not found");
      const onlyChanged = params.only_changed === true;
      const items = [...state.fs.values()]
        .filter((e) => e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes("/"))
        .map((e) => {
          const hasChanges = e.kind === "dir" && [...state.fs.values()].some((child) => child.path.startsWith(`${e.path}/`) && child.git !== undefined);
          return {
            name: e.path.slice(prefix.length),
            path: e.path,
            kind: e.kind,
            ...(e.content === undefined ? {} : { size: utf8Encode(e.content).length }),
            mtime: e.mtime,
            ...(e.git ? { git: e.git } : {}),
            ...(e.kind === "dir" ? { has_changes: hasChanges } : {}),
          };
        })
        .filter((e) => !onlyChanged || e.git !== undefined || e.has_changes === true);
      return { handled: true, result: paginate(items, params.after as string | undefined, params.limit as number | undefined) };
    }

    case "fs/read": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      const entry = state.fs.get(path);
      if (entry?.kind !== "file") throw new MockError("not_found", "file not found");
      const bytes = utf8Encode(entry.content ?? "");
      const offset = (params.offset as number | undefined) ?? 0;
      const length = Math.min(Number(params.length ?? SHARED_CONSTANTS.fs_chunk_bytes), SHARED_CONSTANTS.fs_chunk_bytes);
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + length));
      const binary = hasNulByte(bytes);
      const editLimit = entry.editLimit ?? SHARED_CONSTANTS.fs_edit_max_bytes;
      return {
        handled: true,
        result: {
          content_base64: Buffer.from(slice).toString("base64"),
          total_bytes: bytes.length,
          version: sha256Hex(bytes),
          binary,
          editable: !binary && bytes.length <= editLimit,
          fs_edit_max_bytes: editLimit,
          eof: offset + slice.length >= bytes.length,
        },
      };
    }

    case "fs/write_chunk":
    case "fs/write": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      if (!isWritablePath(path)) throw new MockError("read_only_path", "path outside home directory is read-only");
      const upload = typeof params.upload === "string" ? params.upload : undefined;
      const staged = upload ? state.fsUploads.get(upload) : undefined;
      const editLimit = state.fs.get(path)?.editLimit ?? SHARED_CONSTANTS.fs_edit_max_bytes;
      if (upload && (!staged || staged.session !== rec.id || staged.path !== path)) throw new MockError("invalid_params", "unknown upload");
      if (op === "fs/write_chunk") {
        const total = Number(params.total_bytes);
        if (total > editLimit) throw new MockError("file_too_large", "file exceeds editable limit");
        const id = upload ?? nextId(state, "upload");
        const part = staged ?? { session: rec.id, path, chunks: [] as Buffer[], total, offset: 0 };
        const chunk = Buffer.from(String(params.content_base64), "base64");
        if (!chunk.length || chunk.length > SHARED_CONSTANTS.fs_chunk_bytes || part.offset !== params.offset || part.total !== total || part.offset + chunk.length > total)
          throw new MockError("invalid_params", "invalid chunk");
        if (!upload) {
          for (const [oldId, other] of state.fsUploads) {
            if (other.session === rec.id && other.path === path) state.fsUploads.delete(oldId);
          }
        }
        part.chunks.push(chunk);
        part.offset += chunk.length;
        state.fsUploads.set(id, part);
        return { handled: true, result: { upload: id, offset: part.offset } };
      }
      if (staged && staged.offset !== staged.total) throw new MockError("invalid_params", "incomplete upload");
      if (upload) state.fsUploads.delete(upload);
      const text = staged ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(staged.chunks, staged.total)) : String(params.text);
      const bytes = utf8Encode(text);
      if (bytes.length > editLimit) throw new MockError("file_too_large", "file exceeds editable limit");
      const existing = state.fs.get(path);
      const baseVersion = params.base_version as string | null;
      if (baseVersion === null) {
        if (existing) throw new MockError("file_exists", "file already exists");
      } else {
        if (existing?.kind !== "file") throw new MockError("not_found", "file not found");
        const curVer = sha256Hex(utf8Encode(existing.content ?? ""));
        if (curVer !== baseVersion) throw new MockError("file_changed", "file changed since last read", { current_version: curVer });
      }
      state.fs.set(path, { path, kind: "file", content: text, mtime: nowIso(state), git: existing ? "M" : "A" });
      for (const w of state.fsWatches.values()) {
        if (w.session === rec.id && (path === w.path || path.startsWith(`${w.path}/`))) {
          listeners.onNotification("_cove/fs/changed", { watch: w.watch, paths: [path] });
        }
      }
      return { handled: true, result: { version: sha256Hex(bytes) } };
    }

    case "fs/trash": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      if (!isWritablePath(path)) throw new MockError("read_only_path", "path outside home directory is read-only");
      if (!state.fs.delete(path)) throw new MockError("not_found", "path not found");
      return { handled: true, result: {} };
    }

    case "fs/download": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      const entry = state.fs.get(path);
      if (entry?.kind !== "file") throw new MockError("not_found", "file not found");
      const bytes = utf8Encode(entry.content ?? "");
      const id = nextId(state, "0190a8d1");
      const expiresAtMs = state.now() + TEN_MINUTES_MS;
      state.downloads.set(id, { id, session: rec.id, path, mime: "application/octet-stream", bytes, expiresAtMs });
      return { handled: true, result: { download: id, size: bytes.length, mime: "application/octet-stream", expires_at: isoAt(expiresAtMs) } };
    }

    case "fs/watch": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      const watch = nextId(state, "0190a8w1");
      state.fsWatches.set(watch, { watch, conn: ctx.conn?.connId ?? "", session: rec.id, path });
      return { handled: true, result: { watch } };
    }

    case "fs/unwatch": {
      const watch = String(params.watch);
      if (!state.fsWatches.delete(watch)) throw new MockError("not_found", "watch not found");
      return { handled: true, result: {} };
    }

    case "fs/git_status": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const ws = rec.session.workspace?.id ? state.workspaces.get(rec.session.workspace.id) : undefined;
      if (ws && ws.kind !== "git") throw new MockError("not_a_repo", "workspace is not a git repository");
      const items = [...state.fs.values()].filter((e): e is typeof e & { git: "A" | "M" | "D" | "U" } => e.git !== undefined).map((e) => ({ path: e.path, status: e.git }));
      return {
        handled: true,
        result: {
          ...(rec.worktree?.branch ? { branch: rec.worktree.branch } : {}),
          ...paginate(items, params.after as string | undefined, params.limit as number | undefined),
        },
      };
    }

    case "fs/git_diff": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      const path = String(params.path);
      if (isSecretPath(path)) throw new MockError("path_denied", "secret path is denied");
      const entry = state.fs.get(path);
      if (entry?.git === "U" && entry.content && Buffer.byteLength(entry.content) > SHARED_CONSTANTS.fs_chunk_bytes) {
        return { handled: true, result: { hunks: [], untracked_version: sha256Hex(utf8Encode(entry.content)) } };
      }
      const hunks = entry?.diffLines ? [{ old_start: 1, old_lines: 3, new_start: 1, new_lines: entry.diffLines.length, lines: entry.diffLines }] : [];
      return { handled: true, result: { hunks } };
    }

    case "node/create_join": {
      const token = nextId(state, "join");
      const addr = state.domain.addrs[0] ?? MOCK_ADDRESS;
      const fp = state.domain.fingerprint;
      return {
        handled: true,
        result: {
          command: `curl -fsS -k --pinnedpubkey 'sha256//${fp}' https://${addr}/install.sh | sh`,
          windows_command: `curl.exe -q -fsS -k --pinnedpubkey 'sha256//${fp}' 'https://${addr}/install.ps1' | Out-String | iex`,
          token,
          expires_at: isoAt(state.now() + TEN_MINUTES_MS),
        },
      };
    }

    case "agent/install":
    case "agent/update":
    case "agent/login": {
      const dev = requireOnlineNode(state, String(params.device));
      const agentId = String(params.agent);
      const ag = dev.node?.agents.find((a) => a.agent === agentId);
      if (!ag) throw new MockError("not_found", `agent ${agentId} not known on device`);
      if (ag.setup) throw new MockError("setup_in_progress", "agent setup already running", { session: ag.setup.session });
      if (op === "agent/install" && !ag.installable) throw new MockError("not_installable", "agent cannot be installed automatically");
      if (op !== "agent/install" && !ag.installed) throw new MockError("not_installed", "agent is not installed");
      if (op === "agent/update" && !ag.installable) throw new MockError("not_installable", "agent cannot be updated automatically");
      if (op === "agent/login" && !ag.installable) throw new MockError("login_not_supported", "agent does not support login");
      const now = nowIso(state);
      const sid = nextId(state, "0190a8s1");
      const actor = actorOf(ctx);
      const kind = op === "agent/install" ? "install" : op === "agent/update" ? "update" : "login";
      const session: Session = {
        id: sid,
        host: nodeHost(dev),
        agent: { id: ag.agent, name: ag.name, support: "supported" },
        source: "terminal",
        title: `${kind} ${ag.name}`,
        origin: { kind: "new" },
        run: { id: `run-${sid}`, started_at: now, writable: true },
        state: { presence: "live", activity: "working", since: now, fresh: true, evidence: "hook", record: "none" },
        capabilities: sessionCapabilities(true),
        created_at: now,
        updated_at: now,
        last_activity_at: now,
        ext: { _cove: toJson({ created_by: actor, purpose: "agent_setup" }) },
      };
      const banner = kind === "login" ? `Open https://auth.example.test/device and enter code COVE-4829\r\n` : `${kind === "install" ? "Installing" : "Updating"} ${ag.name}...\r\nDone.\r\n`;
      state.sessions.set(sid, {
        id: sid,
        device: dev.id,
        created_by: actor,
        branch_gone: false,
        opened_at: now,
        purpose: "agent_setup",
        session,
        epoch: 1,
        seq: 1,
        events: [],
        turns: [],
        items: [],
        interactions: [],
        inputs: [],
        fullContent: new Map(),
        terminal: { cols: 100, rows: 30, scrollback: utf8Encode(banner) },
        previews: new Map(),
      });
      delete ag.failed_setup;
      ag.setup = { kind, session: sid };
      dev.version += 1;
      broadcastDevice(state, listeners, dev);
      if (kind === "login") {
        listeners.onNotification("_cove/agent/login_hinted", { session: sid, kind: "device_code", url: "https://auth.example.test/device", code: "COVE-4829" });
      }
      return { handled: true, result: { session: sid } };
    }

    case "audit/list": {
      const items = state.audit.filter((a) => {
        if (params.session && a.session !== params.session) return false;
        if (params.target && a.target !== params.target) return false;
        return true;
      });
      return { handled: true, result: paginate(items, params.after as string | undefined, params.limit as number | undefined) };
    }

    case "doctor/run": {
      const device = state.devices.get(String(params.device ?? ctx.deviceId));
      if (!device) throw new MockError("not_found", "Unknown device");
      const backupOk = state.domain.backup.last?.ok !== false;
      const online = Boolean(device.node?.online);
      const checks = [
        { scope: "hub", name: "database", ok: true },
        { scope: "hub", name: "tls_cert", ok: true },
        { scope: "hub", name: "backup", ok: backupOk, ...(backupOk ? {} : { reason: state.domain.backup.last?.error ?? "backup_failed" }) },
        { scope: device.id, name: "connection", ok: online, ...(online ? {} : { reason: "host_unreachable" }) },
        ...(online ? (device.node?.agent_files ?? []).map(agentFileCheck) : []),
      ];
      return { handled: true, result: { checks } };
    }

    case "task/get": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      return { handled: true, result: { task, next_runs: task.paused ? [] : upcomingRuns(state, task.triggers, 3) } };
    }

    case "task/create": {
      const triggers = params.triggers as TaskTrigger[];
      const nextRuns = upcomingRuns(state, triggers, 1);
      const action = params.action as TaskAction;
      if (action.kind === "create") {
        const dev = state.devices.get(action.device);
        if (!dev) throw new MockError("device_not_usable", "cannot use target device");
      } else {
        const rec = state.sessions.get(action.session);
        if (!rec) throw new MockError("not_found", "target session not found");
      }
      const now = nowIso(state);
      const actor = actorOf(ctx);
      const paused = params.paused === true;
      const task: CoveTask = {
        id: nextId(state, "0190a8t1"),
        name: String(params.name),
        triggers,
        paused,
        ...(paused ? { paused_reason: "user" } : {}),
        action,
        created_at: now,
        updated_at: now,
        created_by: actor,
        updated_by: actor,
        ...(paused || nextRuns[0] === undefined ? {} : { next_at: nextRuns[0] }),
        unseen_failure: false,
        version: 1,
      };
      state.tasks.set(task.id, task);
      state.taskRuns.set(task.id, []);
      broadcastTask(state, listeners, { upserts: [task] });
      return { handled: true, result: { task } };
    }

    case "task/update": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      if (task.version !== Number(params.version)) throw new MockError("conflict", "task version mismatch", { current: task as unknown as JsonValue });
      const changes = params.changes as Partial<{ name: string; triggers: TaskTrigger[]; action: TaskAction }>;
      const nextRuns = upcomingRuns(state, changes.triggers ?? task.triggers, 1);
      if (changes.action?.kind === "create") {
        const dev = state.devices.get(changes.action.device);
        if (!dev) throw new MockError("device_not_usable", "cannot use target device");
      }
      if (changes.name !== undefined) task.name = changes.name;
      if (changes.triggers !== undefined) task.triggers = changes.triggers;
      if (changes.action !== undefined) task.action = changes.action;
      if (!task.paused) {
        if (nextRuns[0] !== undefined) task.next_at = nextRuns[0];
        else delete task.next_at;
      }
      task.updated_at = nowIso(state);
      task.updated_by = actorOf(ctx);
      task.version += 1;
      broadcastTask(state, listeners, { upserts: [task] });
      return { handled: true, result: { task } };
    }

    case "task/delete": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      state.tasks.delete(task.id);
      state.taskRuns.delete(task.id);
      broadcastTask(state, listeners, { removes: [task.id] });
      return { handled: true, result: {} };
    }

    case "task/duplicate": {
      const src = state.tasks.get(String(params.task));
      if (!src) throw new MockError("not_found", "task not found");
      const now = nowIso(state);
      const actor = actorOf(ctx);
      const copy: CoveTask = {
        ...src,
        id: nextId(state, "0190a8t1"),
        name: `${src.name} (copy)`,
        paused: true,
        paused_reason: "user",
        created_at: now,
        updated_at: now,
        created_by: actor,
        updated_by: actor,
        unseen_failure: false,
        version: 1,
      };
      delete copy.last_run;
      delete copy.next_at;
      state.tasks.set(copy.id, copy);
      state.taskRuns.set(copy.id, []);
      broadcastTask(state, listeners, { upserts: [copy] });
      return { handled: true, result: { task: copy } };
    }

    case "task/pause": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      task.paused = true;
      task.paused_reason = "user";
      delete task.next_at;
      task.updated_at = nowIso(state);
      task.updated_by = actorOf(ctx);
      task.version += 1;
      broadcastTask(state, listeners, { upserts: [task] });
      return { handled: true, result: { task } };
    }

    case "task/resume": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      if (task.paused_reason === "once_done") throw new MockError("once_done", "one-time task already ran");
      task.paused = false;
      delete task.paused_reason;
      const next = upcomingRuns(state, task.triggers, 1)[0];
      if (next !== undefined) task.next_at = next;
      else delete task.next_at;
      task.updated_at = nowIso(state);
      task.updated_by = actorOf(ctx);
      task.version += 1;
      broadcastTask(state, listeners, { upserts: [task] });
      return { handled: true, result: { task } };
    }

    case "task/run": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      const runs = state.taskRuns.get(task.id) ?? [];
      const now = nowIso(state);
      const active = runs.some((r) => r.state === "running");
      const run: TaskRun = active
        ? { id: nextId(state, "0190a8r1"), task: task.id, planned_at: now, trigger: "manual", state: "skipped", reason: "previous_running" }
        : { id: nextId(state, "0190a8r1"), task: task.id, planned_at: now, trigger: "manual", state: "ok", started_at: now, finished_at: now };
      runs.unshift(run);
      state.taskRuns.set(task.id, runs);
      task.last_run = run;
      const runChange = state.topicLog.append({ upserts: [run] }, "task_runs", task.id);
      listeners.onTopicChange("task_runs", task.id, runChange);
      broadcastTask(state, listeners, { upserts: [task] });
      return { handled: true, result: { run } };
    }

    case "task/runs": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      const runs = state.taskRuns.get(task.id) ?? [];
      return {
        handled: true,
        result: { ...paginate(runs, params.after as string | undefined, params.limit as number | undefined), cursor: state.topicLog.cursor("task_runs", task.id) },
      };
    }

    case "task/preview": {
      const count = (params.count as number | undefined) ?? 3;
      return { handled: true, result: { next: previewRuns(state, params.rule as Rule, String(params.timezone), count) } };
    }

    case "task/mark_seen": {
      const task = state.tasks.get(String(params.task));
      if (!task) throw new MockError("not_found", "task not found");
      task.unseen_failure = false;
      broadcastTask(state, listeners, { upserts: [task] });
      return { handled: true, result: { task } };
    }

    case "push/register": {
      if (ctx.clientKind !== "ios") throw new MockError("forbidden", "only iOS clients may register for push notifications");
      return { handled: true, result: {} };
    }

    case "push/unregister":
      return { handled: true, result: {} };

    case "presence/report": {
      // A client in front with a session on screen has seen it: its notifications go everywhere (push.md “By presence: which client it goes to”).
      const session = params.foreground_session;
      if (params.active === true && typeof session === "string" && state.sessions.has(session)) withdrawSeen(state, listeners, session);
      return { handled: true, result: {} };
    }

    default:
      return { handled: false };
  }
}

export { utf8Decode };
