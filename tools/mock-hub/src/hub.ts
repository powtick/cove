// In-process mock hub: connects binary ABP frames, `_cove/*` ops, HTTP routes, topic fan-out and `/notify` SSE streams.
// Does no network I/O of its own, so unit and contract tests can drive it directly with a fake clock.
import { type EventEnvelope, isCommandMethod, isJsonObject, type JsonObject, type JsonValue, type SessionStatus } from "@agent-bridge/protocol";
import { encodeFrame, encodeRpc, FrameDecoder, FrameKind, failure, type Message, notification, parsePacket, RpcErrorCode, success } from "@agent-bridge/wire";
import { COVE_PREFIX, NOTIFICATIONS, NOTIFY_EVENTS, type OpName, type Posted, SESSION_EVENT_TYPES, type Topic } from "@cove/backend/ops";

import { type ConnectionContext, handleAbpMethod, handleTerminalInput } from "./abp.js";
import { applyMockOverrides, handleCoveMethod, type MockSetParams, MockSetParamsSchema, type WatchEntry } from "./cove.js";
import { authenticateRequest, handleHttpRequest } from "./http.js";
import { preserveAuthAcrossReset } from "./persist.js";
import { assertValid, MockError, personalizeDeviceChange, toHttpError, toJson, toRpcError } from "./protocol.js";
import { applyScenario, createSeedState, MOCK_DEFAULTS, type SeedOptions } from "./seed.js";
import type { HubListeners, MockCredential, MockState, ScenarioName } from "./state.js";

export interface ClientTransport {
  send(bytes: Uint8Array): void;
  close(reason: string): void;
}

interface ActiveConn {
  readonly ctx: ConnectionContext;
  readonly transport: ClientTransport;
  readonly decoder: FrameDecoder;
  /** Topic keys this connection is watching: `${topic}` or `${topic}\0${key}`. */
  readonly watches: Set<string>;
}

interface NotifySubscriber {
  readonly clientId: string;
  send(event: string, data: unknown): void;
  close(): void;
}

function watchKey(topic: Topic, key?: string): string {
  return key === undefined ? topic : `${topic}\0${key}`;
}

export class MockHub {
  #state: MockState;
  #nextConn = 1;
  readonly #conns = new Map<string, ActiveConn>();
  readonly #notifySubs = new Set<NotifySubscriber>();
  readonly #listeners: HubListeners;

  constructor(options: SeedOptions = {}) {
    this.#state = createSeedState(options);
    this.#listeners = {
      onTopicChange: (topic, key, change) => {
        if (topic === "sessions" && !key && !("value" in change)) {
          for (const view of change.upserts ?? []) {
            if (isJsonObject(view) && isJsonObject(view.summary) && typeof view.summary.id === "string")
              this.#state.topicLog.appendEvent({ type: SESSION_EVENT_TYPES.changed, session: view.summary.id, view });
          }
          for (const session of change.removes ?? []) this.#state.topicLog.appendEvent({ type: SESSION_EVENT_TYPES.removed, session });
        }
        const wKey = watchKey(topic, key);
        for (const c of this.#conns.values()) {
          if (!c.watches.has(wKey)) continue;
          const payload = topic === "devices" ? personalizeDeviceChange(change, c.ctx.clientId) : change;
          c.transport.send(encodeRpc(notification("_cove/changed", payload as JsonObject)));
        }
      },
      onSessionEvent: (sessionId, envelope) => {
        if (!this.#state.sessions.get(sessionId)?.purpose) this.#state.topicLog.appendEvent({ type: SESSION_EVENT_TYPES.timeline, session: sessionId, envelope: toJson(envelope) });
        const frame = encodeRpc(notification("session/event", envelope as unknown as JsonObject));
        for (const c of this.#conns.values()) {
          if (c.ctx.sessionSubs.has(sessionId)) c.transport.send(frame);
        }
      },
      onSessionStatus: (sessionId, status) => {
        const frame = encodeRpc(notification("session/status", status as unknown as JsonObject));
        for (const c of this.#conns.values()) {
          if (c.ctx.wantsStatus && c.ctx.sessionSubs.has(sessionId)) c.transport.send(frame);
        }
      },
      onNotification: (method, params) => {
        const frame = encodeRpc(notification(method, params as JsonObject));
        for (const c of this.#conns.values()) c.transport.send(frame);
      },
      hasNotifyStream: (clientId) => [...this.#notifySubs].some((sub) => sub.clientId === clientId),
      onNotifyPosted: (posted) => {
        const valid = assertValid("notify.posted", NOTIFY_EVENTS.posted, posted);
        for (const sub of this.#notifySubs) sub.send("posted", valid);
      },
      onNotifyWithdrawn: (ids) => {
        const valid = assertValid("notify.withdrawn", NOTIFY_EVENTS.withdrawn, { ids });
        for (const sub of this.#notifySubs) sub.send("withdrawn", valid);
      },
      onCloseConnections: (reason) => {
        const params = assertValid("connection/closing", NOTIFICATIONS["connection/closing"].params, { reason });
        const frame = encodeRpc(notification("_cove/connection/closing", params as unknown as JsonObject));
        for (const c of [...this.#conns.values()]) {
          c.transport.send(frame);
          c.transport.close(reason);
        }
        // `/notify` says why too, then closes (api.md §4.3).
        for (const sub of [...this.#notifySubs]) {
          sub.send("_cove/connection/closing", params);
          sub.close();
        }
      },
      onCloseClientConnections: (clientId, reason) => {
        const params = assertValid("connection/closing", NOTIFICATIONS["connection/closing"].params, { reason });
        const frame = encodeRpc(notification("_cove/connection/closing", params as unknown as JsonObject));
        for (const c of [...this.#conns.values()]) {
          if (c.ctx.clientId !== clientId) continue;
          c.transport.send(frame);
          c.transport.close(reason);
        }
        for (const sub of [...this.#notifySubs]) {
          if (sub.clientId !== clientId) continue;
          sub.send("_cove/connection/closing", params);
          sub.close();
        }
      },
    };
  }

  get state(): MockState {
    return this.#state;
  }

  /** Authenticates an HTTP or WebSocket upgrade request using `Authorization: Bearer <token>`. */
  authenticate(request: Request): { ok: true; cred: MockCredential } | { ok: false; response: Response } {
    if (this.#state.hubUnreachable) {
      return {
        ok: false,
        response: new Response(JSON.stringify({ error: "host_unreachable", message: "simulated hub unreachable" }), {
          status: 503,
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
      };
    }
    try {
      return { ok: true, cred: authenticateRequest(this.#state, request) };
    } catch (err) {
      return { ok: false, response: this.#refuse(err instanceof MockError ? err : new MockError("invalid_credentials")) };
    }
  }

  /** Switches or overlays named mock scenarios and/or runtime overrides on the running hub (dev control). */
  setScenario(
    scenario: ScenarioName | readonly ScenarioName[] | undefined,
    options: Omit<MockSetParams, "scenario"> = {},
  ): { scenarios: string[]; api: { min: number; max: number }; setup_done: boolean } {
    const list = scenario === undefined ? [] : Array.isArray(scenario) ? scenario : [scenario];
    if (options.reset) {
      const prev = this.#state;
      const next = createSeedState({
        now: prev.now,
        addrs: prev.domain.addrs,
        fingerprint: prev.domain.fingerprint,
        ...(prev.persistDir === undefined ? {} : { persistDir: prev.persistDir }),
      });
      if (!options.reset_credentials) preserveAuthAcrossReset(prev, next);
      this.#state = next;
    }
    for (const s of list) applyScenario(this.#state, s, this.#listeners);
    applyMockOverrides(this.#state, options);
    if (this.#state.hubUnreachable) {
      this.announceRestart();
    }
    if (list.includes("credential-revoked")) {
      this.#listeners.onCloseConnections("credential_revoked");
    }
    return { scenarios: [...this.#state.scenarios], api: this.#state.apiRange, setup_done: this.#state.setupDone };
  }

  /** Handles any HTTP endpoint (`/healthz`, `/auth/*`, `/presence`, `/files/*`, `/fs/downloads/*`, dev `/_mock/set`). */
  async handleHttp(request: Request, address = "local"): Promise<Response> {
    const url = new URL(request.url);
    if (request.method.toUpperCase() === "POST" && url.pathname === "/_mock/set") {
      try {
        const raw = await request.json();
        const parsed = MockSetParamsSchema.safeParse(raw);
        if (!parsed.success) {
          return new Response(JSON.stringify({ error: "invalid_params", message: parsed.error.message }), {
            status: 400,
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        }
        const { scenario, ...rest } = parsed.data;
        const out = this.setScenario(scenario as ScenarioName | ScenarioName[] | undefined, rest);
        return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json; charset=utf-8" } });
      } catch (err) {
        return new Response(JSON.stringify({ error: "invalid_params", message: err instanceof Error ? err.message : String(err) }), {
          status: 400,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
    }
    if (this.#state.hubUnreachable) {
      return new Response(JSON.stringify({ error: "host_unreachable", message: "simulated hub unreachable" }), {
        status: 503,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    return handleHttpRequest(this.#state, this.#listeners, request, address);
  }

  /**
   * Creates a `text/event-stream` response for `GET /notify`, pushing an initial `sync` event immediately. Only
   * desktop clients get the stream (403 `forbidden`), and only while the push module is on (409 `module_disabled`).
   */
  createNotifyResponse(cred: MockCredential): Response {
    if (this.#clientKind(cred) !== "desktop") return this.#refuse(new MockError("forbidden", "only desktop clients read /notify"));
    if (!this.#state.modules.includes("push")) return this.#refuse(new MockError("module_disabled", "the push module is off", { module: "push" }));
    const encoder = new TextEncoder();
    let sub: NotifySubscriber | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (event: string, data: unknown) => {
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            // Stream closed by client.
          }
        };
        sub = {
          clientId: cred.clientId,
          send,
          close: () => {
            if (sub) this.#notifySubs.delete(sub);
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          },
        };
        this.#notifySubs.add(sub);
        const sync = assertValid("notify.sync", NOTIFY_EVENTS.sync, { items: this.#state.notifications });
        send("sync", sync);
      },
      cancel: () => {
        if (sub) this.#notifySubs.delete(sub);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  }

  #clientKind(cred: MockCredential): "desktop" | "ios" {
    const client = this.#state.devices.get(cred.deviceId)?.clients.find((c) => c.id === cred.clientId);
    return client?.kind === "ios" ? "ios" : "desktop";
  }

  #refuse(error: MockError): Response {
    const { status, body } = toHttpError(error);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
  }

  /** Registers an authenticated `/abp` client connection and returns its connection id. */
  openClient(cred: MockCredential, transport: ClientTransport): string {
    const connId = `mc-${this.#nextConn++}`;
    const clientKind = this.#clientKind(cred);
    const ctx: ConnectionContext = {
      connId,
      clientId: cred.clientId,
      deviceId: cred.deviceId,
      clientKind,
      abpInitialized: false,
      wantsStatus: false,
      coveInitialized: false,
      sessionSubs: new Set(),
      terminalChannels: new Map(),
      channelSessions: new Map(),
      nextChannel: 1,
      sendTerminalOutput: (channel, bytes) => transport.send(encodeFrame(FrameKind.TerminalOutput, channel, bytes)),
      sendRpcNotification: (method, params) => transport.send(encodeRpc(notification(method, params as JsonObject))),
    };
    this.#conns.set(connId, { ctx, transport, decoder: new FrameDecoder(), watches: new Set() });
    return connId;
  }

  /** Feeds binary WebSocket bytes from a connected `/abp` client. */
  onClientBytes(connId: string, bytes: Uint8Array): void {
    const active = this.#conns.get(connId);
    if (!active) return;
    const { frames, error } = active.decoder.push(bytes);
    if (error) {
      active.transport.close(`frame error: ${error.kind}`);
      this.closeClient(connId);
      return;
    }
    for (const frame of frames) {
      if (frame.kind === FrameKind.TerminalInput) {
        handleTerminalInput(this.#state, this.#listeners, active.ctx, frame.channel, frame.payload);
        continue;
      }
      if (frame.kind !== FrameKind.Rpc) continue;
      const packet = parsePacket(frame.payload);
      if (!packet.ok) {
        active.transport.send(encodeRpc(failure(null, { code: RpcErrorCode.ParseError, message: packet.error.message })));
        continue;
      }
      const messages: Message[] = packet.value.kind === "batch" ? packet.value.messages : [packet.value.message];
      for (const msg of messages) {
        if (msg.kind === "request") this.#handleRequest(active, msg.id, msg.method, msg.params);
      }
    }
  }

  closeClient(connId: string): void {
    this.#conns.delete(connId);
  }

  /** Announces `hub_restarting` to all connected clients and closes their connections cleanly. */
  announceRestart(): void {
    this.#listeners.onCloseConnections("hub_restarting");
  }

  /** Direct in-process `_cove` op call (used by contract and unit tests without network I/O). */
  callOp(
    op: OpName,
    params: unknown,
    token: string = MOCK_DEFAULTS.defaultToken,
    options: { caller?: "client" | "cli" | "task"; agentSession?: string; clientKind?: "desktop" | "ios" } = {},
  ): { ok: true; result: JsonValue } | { ok: false; error: { name: string } } {
    const cred = this.#state.credentials.get(token);
    if (!cred) return { ok: false, error: { name: "invalid_credentials" } };
    if (cred.revoked) return { ok: false, error: { name: "credential_revoked" } };
    const dev = this.#state.devices.get(cred.deviceId);
    const client = dev?.clients.find((c) => c.id === cred.clientId);
    const clientKind = options.clientKind ?? (client?.kind === "ios" ? "ios" : "desktop");
    const afterReply: (() => void)[] = [];
    try {
      const result = handleCoveMethod(
        this.#state,
        this.#listeners,
        {
          clientId: cred.clientId,
          deviceId: cred.deviceId,
          clientKind,
          caller: options.agentSession ? "cli" : (options.caller ?? "client"),
          agentSession: options.agentSession,
          onResetState: (next) => {
            this.#state = next;
          },
          onAfterReply: (fn) => afterReply.push(fn),
        },
        op,
        params,
      );
      for (const fn of afterReply) fn();
      return { ok: true, result };
    } catch (err) {
      if (err instanceof MockError) return { ok: false, error: { name: err.name } };
      return { ok: false, error: { name: "internal" } };
    }
  }

  /** Pushes a synthetic notification to the `/notify` SSE streams (for D7 / notification testing). */
  pushNotification(posted: Posted): void {
    this.#state.notifications.push(posted);
    this.#listeners.onNotifyPosted(posted);
  }

  #handleRequest(active: ActiveConn, id: string | number, method: string, params: unknown): void {
    const afterReply: (() => void)[] = [];
    try {
      let result: JsonValue;
      if (method.startsWith(COVE_PREFIX)) {
        const bare = method.slice(COVE_PREFIX.length);
        result = handleCoveMethod(
          this.#state,
          this.#listeners,
          {
            clientId: active.ctx.clientId,
            deviceId: active.ctx.deviceId,
            clientKind: active.ctx.clientKind,
            caller: "client",
            conn: active.ctx,
            onWatch: (entries: WatchEntry[]) => {
              for (const e of entries) active.watches.add(watchKey(e.topic, e.key));
            },
            onUnwatch: (entries) => {
              for (const e of entries) active.watches.delete(watchKey(e.topic, e.key));
            },
            onResetState: (next) => {
              this.#state = next;
            },
            onAfterReply: (fn) => afterReply.push(fn),
          },
          bare,
          params,
        );
      } else if (isCommandMethod(method)) {
        result = handleAbpMethod(this.#state, this.#listeners, active.ctx, method, params);
      } else {
        active.transport.send(encodeRpc(failure(id, { code: RpcErrorCode.MethodNotFound, message: `unknown method: ${method}`, data: { name: "method_not_found" } })));
        return;
      }
      active.transport.send(encodeRpc(success(id, result)));
      for (const fn of afterReply) fn();
    } catch (err) {
      if (err instanceof MockError) {
        active.transport.send(encodeRpc(failure(id, toRpcError(err))));
        if (err.name === "client_outdated") active.transport.close("client_outdated");
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      active.transport.send(encodeRpc(failure(id, { code: RpcErrorCode.InternalError, message, data: { name: "internal", retryable: false } })));
    }
  }
}

export type { EventEnvelope, SessionStatus };
