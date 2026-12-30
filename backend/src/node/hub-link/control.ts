// I/O driver for the node ↔ hub `/node` control WebSocket: connects `ControlLinkMachine`,
// `LinkManager`, `IdentityStore`, `RequestLedger`, and typed hub requests/notifications.
import type { JsonValue } from "@agent-bridge/protocol";
import type * as z from "zod";
import { callTimeoutMs } from "../../ops/call-timeout.js";
import { cliWriteId, lostCliReply } from "../../ops/cli-session.js";
import { NODE_REQUESTS, type NodeToHub, NodeToHubSchema } from "../../ops/node-control.js";
import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import { watchNetwork } from "../../platform/network.js";
import type { WsConnection } from "../../platform/socket.js";
import { NODE_REQUEST_TIMEOUT_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { AgentFileStatus, DeviceAgent, LoginKeychain, Resources, UpdateTargetState } from "../../shared/schemas/device.js";
import type { CoveWorkspace } from "../../shared/schemas/workspace.js";
import type { RequestLedger, RequestStatusResult } from "../requests/ledger.js";
import type { IdentityStore } from "../storage/identity.js";
import { ControlLinkMachine, type ControlOutput, HubFrameSchema, type NodeError, type NodeFacts, type NodeOpName, type WelcomeInfo } from "./control-machine.js";
import { watchHeartbeat } from "./heartbeat.js";
import { type HubClient, HubDialError } from "./hub-client.js";
import type { LinkManager } from "./links.js";
import type { OutboxStateUpdate } from "./outbox.js";

/** An op's answer. `memo` is kept in the request ledger beside the result and never sent to the hub. */
export type OpCallOutcome = { readonly ok: true; readonly result: JsonValue; readonly memo?: JsonValue } | { readonly ok: false; readonly error: NodeError };
export type OpCallHandler = (op: NodeOpName, params: JsonValue, requestId?: string) => Promise<OpCallOutcome>;

export interface ControlLinkCallbacks {
  readonly onConnected?: (welcome: WelcomeInfo) => void;
  readonly onDisconnected?: (reason?: string) => void;
  readonly onResourcesRate?: (intervalSeconds: number) => void;
  readonly onOutdated?: (minVersion: string) => void;
  readonly onRemoved?: () => void;
  readonly onUpdateRequested?: (info: { readonly round?: string; readonly version: string; readonly sha256: string }) => void;
}

export interface ControlLinkOptions {
  readonly hub: HubClient;
  readonly scheduler: Scheduler;
  readonly identity: IdentityStore;
  readonly links: LinkManager;
  readonly ledger: RequestLedger;
  readonly readFacts: () => Promise<NodeFacts>;
  readonly readNetworkHosts?: () => Promise<string[]>;
  readonly onOpCall: OpCallHandler;
  readonly callbacks?: ControlLinkCallbacks;
  readonly requestTimeoutMs?: number;
  readonly log?: Logger;
}

interface PendingRequest {
  readonly writeId: string | undefined;
  readonly timer: TimerHandle;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export class ControlRequestError extends Error {
  readonly code: string;
  readonly nodeError: NodeError;

  constructor(nodeError: NodeError) {
    super(nodeError.message ?? nodeError.name);
    this.name = "ControlRequestError";
    this.code = nodeError.name;
    this.nodeError = nodeError;
  }
}

export class ControlLink {
  readonly #machine = new ControlLinkMachine();
  readonly #hub: HubClient;
  readonly #scheduler: Scheduler;
  readonly #identity: IdentityStore;
  readonly #links: LinkManager;
  readonly #ledger: RequestLedger;
  readonly #readFacts: () => Promise<NodeFacts>;
  readonly #readNetworkHosts: ControlLinkOptions["readNetworkHosts"];
  #network: ReturnType<typeof watchNetwork> | undefined;
  readonly #onOpCall: OpCallHandler;
  readonly #callbacks: ControlLinkCallbacks;
  readonly #requestTimeoutMs: number;
  readonly #log: Logger;

  #ws: WsConnection | undefined;
  #reconnectTimer: TimerHandle | undefined;
  #heartbeat: TimerHandle | undefined;
  #nextReqId = 1;
  #addressWriteFailed = false;
  readonly #pending = new Map<string, PendingRequest>();
  #inFlightOps: Promise<void> = Promise.resolve();

  constructor(options: ControlLinkOptions) {
    this.#hub = options.hub;
    this.#scheduler = options.scheduler;
    this.#identity = options.identity;
    this.#links = options.links;
    this.#ledger = options.ledger;
    this.#readFacts = options.readFacts;
    this.#readNetworkHosts = options.readNetworkHosts;
    this.#onOpCall = options.onOpCall;
    this.#callbacks = options.callbacks ?? {};
    this.#requestTimeoutMs = options.requestTimeoutMs ?? NODE_REQUEST_TIMEOUT_MS;
    this.#log = options.log ?? noopLogger;
  }

  get state() {
    return this.#machine.state;
  }

  get connected(): boolean {
    return this.#machine.state === "connected";
  }

  get welcome(): WelcomeInfo | undefined {
    return this.#machine.welcome;
  }

  /** Resolves once all in-flight op_call handlers and identity writes have settled. */
  async idle(): Promise<void> {
    await this.#inFlightOps;
    await this.#network?.idle();
    await this.#identity.idle();
  }

  start(): void {
    const id = this.#identity.current;
    if (!id) throw new Error("node identity must be loaded before starting control link");
    this.#apply(this.#machine.handle({ type: "start", addrs: id.hub.addrs, fingerprint: id.hub.fingerprint }));
  }

  stop(): void {
    this.#stopReporting();
    this.#rejectAllPending("control link stopped");
    this.#apply(this.#machine.handle({ type: "stop" }));
  }

  #startReporting(): void {
    if (!this.#readNetworkHosts) return;
    this.#network = watchNetwork({
      scheduler: this.#scheduler,
      read: this.#readNetworkHosts,
      publish: (hosts) => {
        this.#sendIfConnected({ type: "host_addresses", hosts });
      },
      onError: () => this.#log.warn("host_addresses_failed"),
    });
  }

  #stopReporting(): void {
    if (this.#network) runDetached("stop_network", this.#network.stop());
    this.#network = undefined;
  }

  // ------------------------------------------------------------------ node → hub notifications

  sendResources(sample: Resources): boolean {
    return this.#sendIfConnected({ type: "resources", sample });
  }

  sendAgentFiles(files: AgentFileStatus[]): boolean {
    return this.#sendIfConnected({ type: "agent_files", files });
  }

  sendLoginKeychain(check: LoginKeychain): boolean {
    return this.#sendIfConnected({ type: "login_keychain", check });
  }

  sendAgentsProbed(agents: DeviceAgent[]): boolean {
    return this.#sendIfConnected({ type: "agents_probed", agents });
  }

  sendWorktrees(workspaces: CoveWorkspace[]): boolean {
    return this.#sendIfConnected({ type: "worktrees", workspaces });
  }

  sendOutboxState(state: OutboxStateUpdate): boolean {
    return this.#sendIfConnected({
      type: "outbox_state",
      pending_bytes: state.pending_bytes,
      ...(state.error === undefined ? {} : { error: state.error }),
    });
  }

  sendFsChanged(watch: string, paths: readonly string[]): boolean {
    return this.#sendIfConnected({
      type: "fs_changed",
      watch,
      paths: [...paths],
    });
  }

  sendLoginHint(hint: { readonly session: string; readonly kind: "url" | "device_code"; readonly url?: string; readonly code?: string }): boolean {
    return this.#sendIfConnected({
      type: "login_hint",
      session: hint.session,
      kind: hint.kind,
      ...(hint.url === undefined ? {} : { url: hint.url }),
      ...(hint.code === undefined ? {} : { code: hint.code }),
    });
  }

  sendUpdateStatus(status: { readonly round?: string; readonly version: string; readonly state: UpdateTargetState; readonly error?: string }): boolean {
    return this.#sendIfConnected({
      type: "update_status",
      ...(status.round === undefined ? {} : { round: status.round }),
      version: status.version,
      state: status.state,
      ...(status.error === undefined ? {} : { error: status.error }),
    });
  }

  // ------------------------------------------------------------------ node → hub requests

  async archivedSessions(sessions: readonly string[]): Promise<string[]> {
    const params = NODE_REQUESTS.archived_sessions.params.parse({ sessions });
    const result = await this.#request("archived_sessions", params, NODE_REQUESTS.archived_sessions.result);
    return result.archived;
  }

  requestLaunchParams(params: z.input<typeof NODE_REQUESTS.launch_params.params>): Promise<z.output<typeof NODE_REQUESTS.launch_params.result>> {
    return this.#request("launch_params", NODE_REQUESTS.launch_params.params.parse(params), NODE_REQUESTS.launch_params.result);
  }

  requestCliCall(params: z.input<typeof NODE_REQUESTS.cli_call.params>): Promise<z.output<typeof NODE_REQUESTS.cli_call.result>> {
    return this.#request("cli_call", NODE_REQUESTS.cli_call.params.parse(params), NODE_REQUESTS.cli_call.result, Math.max(this.#requestTimeoutMs, callTimeoutMs(params.op)));
  }

  /** Looks up local `requests.json` results for hub reconciliation queries. */
  reconcileRequests(requestIds: readonly string[]): RequestStatusResult {
    return this.#ledger.lookup(requestIds);
  }

  // ------------------------------------------------------------------ internals

  #sendIfConnected(frame: NodeToHub): boolean {
    if (!this.connected || !this.#ws) return false;
    this.#sendRaw(frame);
    return true;
  }

  #sendRaw(frame: NodeToHub): void {
    const validated = NodeToHubSchema.parse(frame);
    this.#ws?.sendText(JSON.stringify(validated));
  }

  #request<T>(type: keyof typeof NODE_REQUESTS, params: Record<string, unknown>, resultSchema: z.ZodType<T>, timeoutMs = this.#requestTimeoutMs): Promise<T> {
    if (!this.connected || !this.#ws) {
      return Promise.reject(new ControlRequestError({ name: "host_unreachable", retryable: true, message: "hub control link is offline" }));
    }
    const writeId = type === "cli_call" && typeof params.op === "string" ? cliWriteId(params.op, params.params) : undefined;
    const id = `nr-${this.#nextReqId++}`;
    return new Promise<T>((resolve, reject) => {
      const timer = this.#scheduler.scheduleOnce(() => {
        this.#pending.delete(id);
        reject(new ControlRequestError(lostCliReply(writeId, `hub did not answer ${type} in time`)));
      }, timeoutMs);

      this.#pending.set(id, {
        writeId,
        timer,
        resolve: (value) => {
          const parsed = resultSchema.safeParse(value);
          if (!parsed.success) {
            reject(new Error(`invalid ${type}_result from hub: ${parsed.error.message}`));
          } else {
            resolve(parsed.data);
          }
        },
        reject,
      });

      const frame = NodeToHubSchema.parse({ type, id, ...params });
      this.#ws?.sendText(JSON.stringify(frame));
    });
  }

  #apply(outputs: readonly ControlOutput[]): void {
    for (const output of outputs) {
      this.#carryOut(output);
    }
  }

  #disconnected(reason?: string): void {
    this.#log.info("hub_control_disconnected", { reason: errorCodeForLog(reason, "control_closed") });
    this.#stopReporting();
    this.#rejectAllPending(reason ?? "hub disconnected");
    this.#callbacks.onDisconnected?.(reason);
  }

  #carryOut(output: ControlOutput): void {
    switch (output.type) {
      case "dial":
        runDetached("control_dial", this.#dial(output.addrs, output.fingerprint));
        return;
      case "close_ws":
        this.#heartbeat?.cancel();
        this.#ws?.close(1000, output.reason);
        this.#ws = undefined;
        return;
      case "close_all_links":
        this.#links.closeAll();
        return;
      case "schedule_reconnect":
        this.#reconnectTimer?.cancel();
        this.#reconnectTimer = this.#scheduler.scheduleOnce(() => {
          this.#reconnectTimer = undefined;
          this.#apply(this.#machine.handle({ type: "reconnect_timer" }));
        }, output.delayMs);
        return;
      case "cancel_reconnect":
        this.#reconnectTimer?.cancel();
        this.#reconnectTimer = undefined;
        return;
      case "send":
        this.#sendRaw(output.message);
        return;
      case "connected":
        this.#log.info("hub_control_connected", { device: output.welcome.device_id, addr: this.#hub.addr });
        if (output.welcome.report_host_addresses) this.#startReporting();
        this.#callbacks.onConnected?.(output.welcome);
        return;
      case "disconnected":
        this.#disconnected(output.reason);
        return;
      case "open_link":
        runDetached("link_open", this.#openLink(output.link, output.kind));
        return;
      case "close_link":
        this.#links.close(output.link, "hub_requested");
        return;
      case "resources_rate":
        this.#callbacks.onResourcesRate?.(output.interval_s);
        return;
      case "op_call": {
        const task = this.#handleOpCall(output.id, output.op, output.params, output.request_id);
        this.#inFlightOps = this.#inFlightOps.then(() => task).catch(() => undefined);
        runDetached("op_call", task);
        return;
      }
      case "request_status": {
        const result = this.#ledger.lookup(output.request_ids);
        this.#sendIfConnected({ type: "request_status_result", id: output.id, ok: true, result });
        return;
      }
      case "persist_hub":
        return this.#persistHub(output);
      case "persist_credential":
        runDetached("persist_credential", this.#identity.rotateCredential(output.credential));
        return;
      case "update_requested":
        this.#callbacks.onUpdateRequested?.({
          ...(output.round === undefined ? {} : { round: output.round }),
          version: output.version,
          sha256: output.sha256,
        });
        return;
      case "outdated":
        this.#stopReporting();
        this.#rejectAllPending("node_outdated");
        this.#callbacks.onOutdated?.(output.min_version);
        return;
      case "removed":
        this.#stopReporting();
        this.#rejectAllPending("node_removed");
        runDetached(
          "identity_remove",
          this.#identity.remove().finally(() => this.#callbacks.onRemoved?.()),
        );
        return;
      case "reply":
        this.#resolvePending(output);
        return;
    }
  }

  #persistHub(output: Extract<ControlOutput, { type: "persist_hub" }>): void {
    const saved = this.#identity.current?.hub;
    const active = this.#hub.addr;
    const { addrs, fingerprint } = output;
    const fallback = !this.welcome?.report_host_addresses && active && saved?.fingerprint === fingerprint && !addrs.includes(active) ? active : undefined;
    if (!this.#addressWriteFailed && saved?.fingerprint === fingerprint && saved.fallback === fallback && saved.addrs.length === addrs.length && addrs.every((addr, i) => addr === saved.addrs[i]))
      return;
    this.#addressWriteFailed = false;
    runDetached("persist_hub", this.#identity.updateHub(addrs, fingerprint, fallback), (_, error) => {
      this.#addressWriteFailed = true;
      this.#log.warn("persist_hub_failed", { code: errorCodeForLog(error, "write_failed") });
    });
  }

  #lost(reason?: string): void {
    this.#heartbeat?.cancel();
    this.#ws = undefined;
    this.#apply(this.#machine.handle({ type: "ws_closed", ...(reason === undefined ? {} : { reason }) }));
  }

  async #dial(addrs: readonly string[], fingerprint: string): Promise<void> {
    if (!this.#identity.current) return;
    let conn: WsConnection;
    try {
      conn = await this.#hub.connect(addrs, fingerprint);
    } catch (error) {
      const code = errorCodeForLog(error, "control_dial_failed");
      this.#log.warn("control_dial_failed", error instanceof HubDialError ? { failures: error.failures } : { code });
      this.#apply(this.#machine.handle({ type: "ws_dial_failed", reason: code }));
      return;
    }

    if (this.#machine.state !== "connecting") {
      conn.close(1000, "superseded");
      return;
    }

    this.#ws = conn;
    conn.onText((text) => {
      if (this.#ws !== conn) return;
      this.#onTextFrame(text);
    });
    conn.onClose((info) => {
      if (this.#ws !== conn) return;
      this.#lost(info.reason);
    });
    this.#heartbeat = watchHeartbeat(conn, this.#scheduler, () => {
      if (this.#ws !== conn) return;
      // First: its own close must not count as a second loss.
      this.#ws = undefined;
      conn.close(1001, "heartbeat_timeout");
      this.#lost("heartbeat_timeout");
    });

    const facts = await this.#readFacts();
    if (this.#ws !== conn) return;
    this.#apply(this.#machine.handle({ type: "ws_opened", facts }));
  }

  #onTextFrame(text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.#log.warn("control_invalid_json");
      return;
    }
    const parsed = HubFrameSchema.safeParse(raw);
    if (!parsed.success) {
      this.#log.warn("control_invalid_frame", { code: "schema_mismatch" });
      return;
    }
    this.#apply(this.#machine.handle({ type: "hub_message", message: parsed.data }));
  }

  async #openLink(link: string, kind: "bridge" | "store"): Promise<void> {
    try {
      await this.#links.open(link, kind);
    } catch (error) {
      this.#log.warn("link_open_failed", { link, kind, code: errorCodeForLog(error, "link_open_failed") });
    }
  }

  async #handleOpCall(id: string, op: NodeOpName, params: JsonValue, requestId?: string): Promise<void> {
    if (requestId !== undefined) {
      const existing = this.#ledger.get(requestId);
      if (existing) {
        this.#sendOpCallResult(
          id,
          existing.state === "done" ? { ok: true, result: existing.result ?? {} } : { ok: false, error: existing.error ?? { name: "internal", retryable: false, message: "recorded failure" } },
        );
        return;
      }
    }

    let outcome: OpCallOutcome;
    try {
      outcome = await this.#onOpCall(op, params, requestId);
    } catch (error) {
      this.#log.error("op_call_unhandled", { op, ...(requestId === undefined ? {} : { request_id: requestId }), code: errorCodeForLog(error, "internal_error") });
      outcome = { ok: false, error: { name: "internal", retryable: false, message: "internal node error" } };
    }

    if (requestId !== undefined) {
      if (outcome.ok) await this.#ledger.recordDone(requestId, op, outcome.result, outcome.memo);
      // Admission refusals have no side effects. The hub retries them with the original request id.
      else if (outcome.error.name !== "rate_limited") await this.#ledger.recordFailed(requestId, op, outcome.error);
    }
    this.#sendOpCallResult(id, outcome);
  }

  #sendOpCallResult(id: string, outcome: OpCallOutcome): void {
    if (!this.connected) return;
    if (outcome.ok) {
      this.#sendRaw({ type: "op_call_result", id, ok: true, result: outcome.result });
    } else {
      this.#sendRaw({ type: "op_call_result", id, ok: false, error: outcome.error });
    }
  }

  #resolvePending(reply: Extract<ControlOutput, { type: "reply" }>): void {
    const pending = this.#pending.get(reply.id);
    if (!pending) return;
    this.#pending.delete(reply.id);
    pending.timer.cancel();
    if (reply.ok) pending.resolve(reply.result);
    else pending.reject(new ControlRequestError(reply.error));
  }

  #rejectAllPending(reason: string): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      pending.timer.cancel();
      pending.reject(new ControlRequestError(lostCliReply(pending.writeId, reason)));
    }
  }
}
