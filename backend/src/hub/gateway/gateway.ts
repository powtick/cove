// The hub gateway (docs/architecture/operations.md §1, api.md §2–§4): every frame of every client connection
// passes here before the aggregator sees it. It answers the handshake (`initialize` with the aggregator's
// capabilities, `_cove/hello`), `_cove/*` (through `OpCalls`) and `_cove/watch`; ABP methods go on to the aggregator
// when the policy table lets them, with `ext._cove` stamped. Answers coming back are watched for what the gateway
// must remember: the handshake, terminal channels, subscribed sessions, and the audit of writes.
// On `hosts/list` replies and `hosts/changed` notifications the gateway supplies current names from the device table.
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";
import { encodeFrame, type Frame, type RequestId, type Response } from "@agent-bridge/wire";
import { cliWriteId } from "../../ops/cli-session.js";
import { COVE_PREFIX, HelloParamsSchema, isCliAbpMethod, type OpName, opMethod, SHARED_CONSTANTS, topicModule, UnwatchParamsSchema, WatchParamsSchema } from "../../ops/index.js";
import { COVE_API_VERSION } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import { olderThan } from "../../shared/version.js";
import { deviceNamesForHosts } from "../db/repos/nodes.js";
import { readSettings } from "../db/repos/settings.js";
import type { LoginHintSink } from "../handlers/agent-setup.js";
import { type Effects, jsonObject } from "../handlers/context.js";
import type { FsChangedSink } from "../handlers/fs-watch.js";
import { resourcesChange } from "../handlers/topics.js";
import { upgradeHubForRound } from "../handlers/updates.js";
import type { Outcome } from "../outcome.js";
import { Watchers } from "../watch/watchers.js";
import { AbpCalls, type ForwardedAbp } from "./abp-calls.js";
import { isOpName, OpCalls } from "./calls.js";
import { dispatchLetter } from "./cli-letter.js";
import { cliParams } from "./cli-params.js";
import { Connection, idKey } from "./connection.js";
import { abpErrorName, callFrame, errorData, errorFrame, notifyFrame, type Params, readFrame, readUpstream, resultFrame } from "./frames.js";
import type { OpDeps } from "./ops.js";
import type { Principal } from "./policy/index.js";
import { Publisher, personalizeDevices, publishCodeUsed } from "./publish.js";
import { sessionSeen, taskSeen } from "./seen.js";
import type { HubSelf } from "./self.js";
import type { ClientSink, ConnectionInfo, Upstream } from "./transport.js";

export type ClosingReason = "credential_revoked" | "hub_restarting";

export type CliReply = { readonly ok: true; readonly result: JsonValue } | { readonly ok: false; readonly error: JsonObject };

export interface CliCalled {
  readonly reply: CliReply;
  readonly effects?: Effects | undefined;
}

export interface GatewayOptions {
  readonly deps: Omit<OpDeps, "cursor">;
  readonly upstream: Upstream;
  /** Transport for allowed ABP methods whose replies go to the CLI instead of a client socket. */
  readonly cliAbp: Pick<HubSelf, "dispatch">;
  /** This run's boot number: the `epoch` of every cursor. */
  readonly epoch: number;
  readonly minClient: { readonly desktop: string; readonly ios: string };
  readonly log?: Logger;
  /** The rate nodes should sample resources at changed (someone started or stopped watching them live). */
  readonly onSessions: (ids: readonly string[]) => void;
  readonly onResourcesRate?: (intervalS: number) => void;
  /** What follows `node/remove`'s transaction: the node cut off, its sessions closed in the hosted store (`nodes/retire.ts`). */
  readonly retireNodes: (devices: readonly string[]) => Promise<void>;
}

/** Capabilities a client connection is not offered (api.md §2). */
const HIDDEN_CAPABILITIES = ["bridge.import@1"];

export class Gateway {
  readonly deps: OpDeps;
  readonly watchers: Watchers;
  readonly publisher: Publisher;
  readonly calls: OpCalls;
  readonly #abpCalls: AbpCalls;
  readonly #cliAbp: GatewayOptions["cliAbp"];
  readonly #upstream: Upstream;
  readonly #minClient: GatewayOptions["minClient"];
  readonly #onSessions: GatewayOptions["onSessions"];
  readonly #retireNodes: GatewayOptions["retireNodes"];
  readonly #log: Logger;
  readonly #conns = new Map<string, Connection>();
  #upgrading: Promise<void> = Promise.resolve();

  constructor(options: GatewayOptions) {
    const live = options.deps.live;
    this.watchers = new Watchers({
      epoch: options.epoch,
      snapshot: async (topic) => (topic === "device_resources" ? resourcesChange(live.resources.snapshot()) : undefined),
      onLive: (conn, on) => {
        const rate = live.resources.setLive(conn, on);
        if (rate !== undefined) options.onResourcesRate?.(rate);
      },
    });
    this.deps = { ...options.deps, cursor: (topic, key) => this.watchers.cursor(topic, key) };
    this.publisher = new Publisher(this.deps, this.watchers, this.deps.peerEvents, (ids) => this.deps.plugins?.plugins.views(ids) ?? Promise.resolve([]));
    this.#log = options.log ?? noopLogger;
    this.calls = new OpCalls(this.deps, this.#log);
    this.#abpCalls = new AbpCalls(
      this.deps,
      (effects) => this.applyEffects(effects),
      (work, session) => this.#releaseFileWatches(work, session),
    );
    this.#cliAbp = options.cliAbp;
    this.#upstream = options.upstream;
    this.#minClient = options.minClient;
    this.#onSessions = options.onSessions;
    this.#retireNodes = options.retireNodes;
  }

  /** The node authenticated the caller. Use the same operation paths that handle App requests. */
  async callCli(principal: Principal, method: string, params: JsonValue, isOpen: () => boolean, requestId: string): Promise<CliCalled> {
    try {
      const addressed = await cliParams(this.deps, principal, method, params);
      if (!addressed.ok) return cliError(addressed.error, addressed.data);
      params = addressed.value;
      if (isOpName(method)) {
        const { outcome, effects } = await this.calls.call(principal, method, params, { requestId });
        return { reply: outcome.ok ? { ok: true, result: outcome.value } : cliError(outcome.error, outcome.data).reply, effects };
      }
      if (!isCliAbpMethod(method)) return cliError("method_not_found");
      if (!isJsonObject(params)) return cliError("invalid_params");
      if (method === "session/prompt") return await dispatchLetter(this.deps, principal, params, (clean) => this.#directAbp(principal, method, clean, isOpen));
      return await this.#directAbp(principal, method, params, isOpen);
    } catch (error) {
      this.#log.error("cli_call_failed", { method, request_id: requestId, code: errorCodeForLog(error, "cli_call_failed") });
      return cliError("internal");
    }
  }

  async #directAbp(principal: Principal, method: string, params: JsonObject, isOpen: () => boolean): Promise<CliCalled> {
    const forwarded = await this.#abpCalls.forward(
      {
        principal,
        stage: "ready",
        isOpen,
        send: async (call, stamped) => ({ call, ...(await this.#cliAbp.dispatch(method, stamped)) }),
      },
      method,
      params,
    );
    if (!forwarded.ok) return cliError(forwarded.error, forwarded.data);
    const message = await forwarded.value?.answer;
    if (forwarded.value === undefined) return cliError("host_unreachable");
    if (message === undefined) {
      const id = cliWriteId(method, params);
      return id ? cliError("result_unknown", { request_id: id }) : cliError("host_unreachable");
    }
    if (await this.#abpCalls.answered(principal, forwarded.value.call, message)) return { reply: { ok: true, result: {} } };
    if ("result" in message) return { reply: { ok: true, result: message.result } };
    const data = message.error.data;
    const name = abpErrorName(data);
    return cliError(name, isJsonObject(data) ? { ...data, name } : undefined);
  }

  /** Whether a client has a connection open. */
  clientOnline(client: string): boolean {
    for (const conn of this.#conns.values()) if (conn.info.principal.kind === "client" && conn.info.principal.client === client) return true;
    return false;
  }

  /** A new authenticated connection: its side of the aggregator opens at once. */
  async connect(info: ConnectionInfo, sink: ClientSink): Promise<void> {
    const conn = new Connection(info, sink);
    const p = info.principal;
    const cameOnline = p.kind === "client" && !this.clientOnline(p.client);
    this.#conns.set(info.id, conn);
    await this.#upstream.open(info.id, {
      frame: (bytes) => this.#fromUpstream(conn, bytes),
      closed: (reason) => this.#drop(conn, reason),
    });
    if (cameOnline) await this.#clientPresence(conn);
  }

  /**
   * Bytes from the client; resolves once every frame in them has been handled, operations answered and their
   * changes pushed. Frames are taken in order; `_cove` operations then run on their own, so one waiting for a node
   * does not hold up the connection's other frames.
   */
  async receive(id: string, bytes: Uint8Array): Promise<void> {
    const conn = this.#conns.get(id);
    if (conn === undefined) return;
    const running: Promise<void>[] = [];
    await conn.enqueue(() => this.#frames(conn, bytes, running));
    await Promise.all(running);
  }

  fsChanged: FsChangedSink = (conn, params) => {
    this.#conns.get(conn)?.push(notifyFrame(opMethod("fs/changed"), jsonObject(params)));
  };

  loginHint: LoginHintSink = (conn, params) => {
    this.#conns.get(conn)?.push(notifyFrame(opMethod("agent/login_hinted"), jsonObject(params)));
  };

  #releaseFileWatches(work: Promise<void>, session?: string): void {
    runDetached("fs_watch_cleanup", work, (event) => this.#log.error(event, session === undefined ? {} : { session }));
  }

  /**
   * Pushes what an operation changed and closes the connections it ended, whichever entry point ran it. Removed
   * nodes are retired first, so the session list pushed after shows their sessions closed.
   */
  async applyEffects(effects: Effects | undefined): Promise<void> {
    if (effects?.code_used) publishCodeUsed(this.#conns.values(), effects.code_used);
    if (effects?.sessions) this.#onSessions(effects.sessions);
    if (effects?.seen) await sessionSeen(this.deps, effects.seen);
    if (effects?.task_seen) await taskSeen(this.deps, effects.task_seen);
    if (effects?.agent_setup !== undefined) this.deps.agentSetups.ready(effects.agent_setup);
    if (effects?.close_clients !== undefined) await this.closeClients(effects.close_clients, "credential_revoked");
    if (effects?.remove_nodes !== undefined) await this.#retireNodes(effects.remove_nodes);
    await this.publisher.effects(effects);
    if (effects?.automations) await this.deps.schedules?.drainAll();
    if (effects?.jobs) this.deps.wakeJobs?.();
    if (effects?.upgrade_hub) this.#upgrading = upgradeHubForRound(this.deps, effects.upgrade_hub, (then) => this.applyEffects(then));
    if (effects?.restart_hub) this.deps.restartHub?.();
  }

  /** Resolves once an update of this hub that was started has been prepared or has failed. */
  upgraded(): Promise<void> {
    return this.#upgrading;
  }

  /** Resolves once everything queued for this connection so far has been taken by its transport. */
  flushed(id: string): Promise<void> {
    return this.#conns.get(id)?.flushed() ?? Promise.resolve();
  }

  /** The transport saw the connection end. */
  async disconnect(id: string): Promise<void> {
    const conn = this.#conns.get(id);
    if (conn !== undefined) await this.#forget(conn);
  }

  /** Tells these clients' connections why, then closes them (credential revoked, …). */
  async closeClients(clients: readonly string[], reason: ClosingReason): Promise<void> {
    await this.deps.push?.closeStreams(reason, clients);
    const ids = new Set(clients);
    for (const conn of [...this.#conns.values()]) {
      if (conn.info.principal.kind === "client" && ids.has(conn.info.principal.client)) await this.close(conn.id, reason);
    }
  }

  /** `_cove/connection/closing { reason }`, then the connection ends (api.md §4.3). */
  async close(id: string, reason: ClosingReason): Promise<void> {
    const conn = this.#conns.get(id);
    if (conn === undefined) return;
    conn.push(notifyFrame(opMethod("connection/closing"), { reason }));
    conn.end(reason);
    await this.#forget(conn);
  }

  /** Everyone, before the hub stops for an upgrade or a restart. */
  async closeAll(reason: ClosingReason): Promise<void> {
    await this.deps.push?.closeStreams(reason);
    for (const id of [...this.#conns.keys()]) await this.close(id, reason);
  }

  async #forget(conn: Connection): Promise<void> {
    if (!this.#conns.delete(conn.id)) return;
    conn.closed = true;
    this.deps.presence.disconnect(conn.id);
    this.watchers.detach(conn.id);
    this.deps.agentSetups.onConnectionClosed(conn.id);
    this.#releaseFileWatches(this.deps.fsWatches.onConnectionClosed(conn.id));
    await this.#upstream.close(conn.id);
    const p = conn.info.principal;
    if (p.kind === "client" && !this.clientOnline(p.client)) await this.#clientPresence(conn);
  }

  async #drop(conn: Connection, reason: string): Promise<void> {
    conn.end(reason);
    await this.#forget(conn);
  }

  /** A client coming online or going offline changes its device's card. */
  async #clientPresence(conn: Connection): Promise<void> {
    const p = conn.info.principal;
    if (p.kind === "client") await this.publisher.devices([p.device]);
  }

  async #frames(conn: Connection, bytes: Uint8Array, running: Promise<void>[]): Promise<void> {
    const decoded = conn.fromClient.push(bytes);
    for (const frame of decoded.frames) {
      if (conn.closed) return;
      await this.#frame(conn, frame, running);
    }
    if (decoded.error !== undefined) await this.#drop(conn, "bad_frame");
  }

  async #frame(conn: Connection, frame: Frame, running: Promise<void>[]): Promise<void> {
    const raw = encodeFrame(frame.kind, frame.channel, frame.payload);
    const incoming = readFrame(frame, raw);
    switch (incoming.kind) {
      case "call": {
        const { id, method, params } = incoming;
        const op = conn.stage === "ready" ? opOf(method) : undefined;
        if (op !== undefined) running.push(this.#guarded(conn, id, method, () => this.#op(conn, id, op, params)));
        else await this.#guarded(conn, id, method, () => this.#call(conn, id, method, params));
        return;
      }
      case "relay":
        if (conn.stage !== "fresh") await this.#upstream.send(conn.id, incoming.frame);
        return;
      case "terminal_input":
        // Authorized when the channel was attached; a channel this connection does not hold is dropped.
        if (conn.stage === "ready" && conn.channels.has(incoming.channel)) await this.#upstream.send(conn.id, incoming.frame);
        return;
      case "unreadable":
        conn.push(errorFrame(null, incoming.error));
        return;
      case "skip":
        return;
    }
  }

  async #call(conn: Connection, id: RequestId, method: string, params: Params | undefined): Promise<void> {
    if (method.startsWith(COVE_PREFIX)) await this.#cove(conn, id, method.slice(COVE_PREFIX.length), params);
    else await this.#abp(conn, id, method, params);
  }

  /** A failure of the hub itself answers `internal`; the connection stays. */
  async #guarded(conn: Connection, id: RequestId, method: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.#log.error("gateway_call_failed", { method, request_id: String(id), code: errorCodeForLog(error) });
      conn.push(errorFrame(id, "internal"));
    }
  }

  // ------------------------------------------------------------------ _cove

  async #cove(conn: Connection, id: RequestId, name: string, params: Params | undefined): Promise<void> {
    if (name === "hello") return this.#hello(conn, id, params);
    if (conn.stage !== "ready") return conn.push(errorFrame(id, "not_initialized"));
    if (name === "watch") return this.#watch(conn, id, params);
    if (name === "unwatch") {
      const parsed = UnwatchParamsSchema.safeParse(params);
      if (!parsed.success) return conn.push(errorFrame(id, "invalid_params"));
      this.watchers.unwatch(conn.id, parsed.data.subscriptions);
      return conn.push(resultFrame(id, {}));
    }
    if (!isOpName(name)) return conn.push(errorFrame(id, "method_not_found"));
    return this.#op(conn, id, name, params);
  }

  async #op(conn: Connection, id: RequestId, name: OpName, params: Params | undefined): Promise<void> {
    const { outcome, effects } = await this.calls.call(conn.info.principal, name, params, {
      stage: conn.stage,
      requestId: String(id),
      connection: {
        id: conn.id,
        isOpen: () => !conn.closed,
        launchProgress: (progress) => conn.push(notifyFrame(opMethod("session/launch_progress"), jsonObject(progress))),
      },
    });
    conn.push(answer(id, outcome));
    await this.applyEffects(effects);
  }

  async #hello(conn: Connection, id: RequestId, params: Params | undefined): Promise<void> {
    if (conn.stage === "fresh") return conn.push(errorFrame(id, "not_initialized"));
    const parsed = HelloParamsSchema.safeParse(params);
    if (!parsed.success) return conn.push(errorFrame(id, "invalid_params"));
    if (!parsed.data.api.includes(COVE_API_VERSION)) return conn.push(errorFrame(id, "unsupported_version", { api: [COVE_API_VERSION] }));
    const min = this.#minClient[parsed.data.client.kind === "ios" ? "ios" : "desktop"];
    if (olderThan(parsed.data.client.version, min)) {
      conn.push(errorFrame(id, "client_outdated", { min_version: min }));
      return this.#drop(conn, "client_outdated");
    }
    const p = conn.info.principal;
    if (p.kind !== "client") return conn.push(errorFrame(id, "forbidden"));
    const settings = await readSettings(this.deps.db);
    if (settings === undefined) return conn.push(errorFrame(id, "internal"));
    conn.stage = "ready";
    this.watchers.attach({ id: conn.id, push: (frame) => conn.push(frame), personalize: (change) => personalizeDevices(change, p.client) });
    const hub = this.deps.hub;
    const result = {
      api: COVE_API_VERSION,
      hub: { id: hub.id, name: settings.name.value.name, version: hub.version },
      client: { id: p.client, device: p.device },
      modules: [...this.deps.modules],
      server_time: this.deps.clock.now().toISOString(),
      constants: SHARED_CONSTANTS,
    };
    conn.push(resultFrame(id, jsonObject(result)));
  }

  async #watch(conn: Connection, id: RequestId, params: Params | undefined): Promise<void> {
    const parsed = WatchParamsSchema.safeParse(params);
    if (!parsed.success) return conn.push(errorFrame(id, "invalid_params"));
    const module = parsed.data.subscriptions.map(({ topic }) => topicModule(topic)).find((m) => m !== undefined && !this.deps.modules.includes(m));
    if (module) return conn.push(errorFrame(id, "module_disabled", { module }));
    const { acks, following } = await this.watchers.watch(conn.id, parsed.data.subscriptions);
    conn.push(resultFrame(id, jsonObject({ subscriptions: acks })));
    for (const frame of following) conn.push(frame);
  }

  // ------------------------------------------------------------------ ABP

  async #abp(conn: Connection, id: RequestId, method: string, params: Params | undefined): Promise<void> {
    if (method === "initialize") return this.#initialize(conn, id, params);
    if (method === "ping") return conn.push(resultFrame(id, {}));
    const forwarded = await this.#abpCalls.forward(
      {
        principal: conn.info.principal,
        stage: conn.stage,
        isOpen: () => !conn.closed,
        send: (call, stamped) => {
          conn.forwarded.set(idKey(id), call);
          return this.#upstream.send(conn.id, callFrame(id, method, stamped));
        },
      },
      method,
      params,
    );
    if (!forwarded.ok) conn.push(errorFrame(id, forwarded.error, forwarded.data));
  }

  async #initialize(conn: Connection, id: RequestId, params: Params | undefined): Promise<void> {
    const kind = conn.info.client_kind;
    const client = isJsonObject(params) && isJsonObject(params.client) ? params.client : undefined;
    const version = typeof client?.version === "string" ? client.version : undefined;
    if (kind !== undefined && version !== undefined && olderThan(version, this.#minClient[kind])) {
      conn.push(errorFrame(id, "client_outdated", { min_version: this.#minClient[kind] }));
      return this.#drop(conn, "client_outdated");
    }
    conn.forwarded.set(idKey(id), { method: "initialize" });
    await this.#upstream.send(conn.id, callFrame(id, "initialize", params));
  }

  // ------------------------------------------------------------------ from the aggregator

  async #fromUpstream(conn: Connection, bytes: Uint8Array): Promise<void> {
    const decoded = conn.fromUpstream.push(bytes);
    for (const frame of decoded.frames) {
      const out = readUpstream(frame);
      let raw = encodeFrame(frame.kind, frame.channel, frame.payload);
      if (out.kind === "response" && out.message.id !== null) {
        const key = idKey(out.message.id);
        const forwarded = conn.forwarded.get(key);
        conn.forwarded.delete(key);
        if (forwarded !== undefined) raw = (await this.#abpAnswered(conn, forwarded, out.message.id, out.message)) ?? raw;
      } else if (out.kind === "hosts_changed" && out.params.host !== undefined) {
        await this.#fillHostNames([out.params.host]);
        raw = notifyFrame("hosts/changed", out.params);
      }
      conn.push(raw);
    }
    if (decoded.error !== undefined) await this.#drop(conn, "bad_upstream_frame");
  }

  // The bridge learns its name on connect and the aggregator rejects addUpstream for an existing id.
  // Update only the names in the freshly decoded frame, with one lookup for all its hosts.
  async #fillHostNames(entries: JsonValue[]): Promise<void> {
    const hosts = entries.flatMap((entry) => (isJsonObject(entry) && isJsonObject(entry.host) && typeof entry.host.id === "string" ? [{ host: entry.host, id: entry.host.id }] : []));
    if (!hosts.length) return;
    const names = await deviceNamesForHosts(
      this.deps.db,
      hosts.map(({ id }) => id),
    );
    for (const { host, id } of hosts) {
      const name = names.get(id);
      if (name !== undefined) host.name = name;
    }
  }

  async #abpAnswered(conn: Connection, forwarded: ForwardedAbp, id: RequestId, message: Response): Promise<Uint8Array | undefined> {
    if (forwarded.method === "initialize" && "result" in message) {
      conn.stage = conn.stage === "fresh" ? "initialized" : conn.stage;
      return resultFrame(id, withoutHiddenCapabilities(message.result));
    }
    if (forwarded.method === "hosts/list" && "result" in message && isJsonObject(message.result) && Array.isArray(message.result.hosts)) {
      await this.#fillHostNames(message.result.hosts);
      return resultFrame(id, message.result);
    }
    if (await this.#abpCalls.answered(conn.info.principal, forwarded, message)) return resultFrame(id, {});
    if (forwarded.session !== undefined && "result" in message) conn.hold(forwarded.method, forwarded.session, message.result);
    return undefined;
  }
}

function answer(id: RequestId, outcome: Outcome<JsonValue>): Uint8Array {
  return outcome.ok ? resultFrame(id, outcome.value) : errorFrame(id, outcome.error, outcome.data);
}

/** The `_cove` operation a method names, if it names one (not `hello`, `watch`, `unwatch`). */
function opOf(method: string): OpName | undefined {
  if (!method.startsWith(COVE_PREFIX)) return undefined;
  const name = method.slice(COVE_PREFIX.length);
  return isOpName(name) ? name : undefined;
}

function cliError(name: string, data?: JsonObject): CliCalled {
  return { reply: { ok: false, error: errorData(name, data) } };
}

function withoutHiddenCapabilities(result: JsonValue): JsonValue {
  if (!isJsonObject(result) || !isJsonObject(result.capabilities)) return result;
  const capabilities: JsonObject = {};
  for (const [key, value] of Object.entries(result.capabilities)) if (!HIDDEN_CAPABILITIES.includes(key)) capabilities[key] = value;
  return { ...result, capabilities };
}
