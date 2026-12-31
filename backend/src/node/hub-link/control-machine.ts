// Pure state machine for the node ↔ hub `/node` control connection (docs/architecture/api.md §6).
import type { JsonValue } from "@agent-bridge/protocol";
import * as z from "zod";
import { HUB_REQUESTS, type NODE_OPS, NODE_REQUESTS, type NodeToHub, NodeWelcomeSchema } from "../../ops/node-control.js";
import { NODE_PROTOCOL_MAX, NODE_PROTOCOL_MIN, NODE_RECONNECT_INITIAL_MS, NODE_RECONNECT_MAX_MS } from "../../shared/constants.js";
import { isLoopbackEndpoint } from "../../shared/schemas/network.js";
import { type NodeError, NodeErrorSchema, type NodeFactsSchema } from "../../shared/schemas/node.js";

export type NodeFacts = z.infer<typeof NodeFactsSchema>;
export type NodeOpName = (typeof NODE_OPS)[number];
export type { NodeError } from "../../shared/schemas/node.js";

const Id = z.string().min(1);
const Version = z.string().min(1);

function exactReply<T extends string, R extends z.ZodType>(type: T, result: R) {
  return z.discriminatedUnion("ok", [
    z.object({ type: z.literal(`${type}_result`), id: Id, ok: z.literal(true), result }),
    z.object({ type: z.literal(`${type}_result`), id: Id, ok: z.literal(false), error: NodeErrorSchema }),
  ]);
}

/** Narrowly typed schema matching `HubToNodeSchema` without generic `ZodObject.extend` widening. */
export const HubFrameSchema = z.union([
  NodeWelcomeSchema,
  z.object({ type: z.literal("node_outdated"), min_version: Version }),
  z.object({ type: z.literal("node_removed") }),
  z.object({ type: z.literal("link_open"), link: Id, kind: z.enum(["bridge", "store"]) }),
  z.object({ type: z.literal("link_close"), link: Id }),
  z.object({ type: z.literal("op_call"), id: Id, ...HUB_REQUESTS.op_call.params.shape }),
  z.object({ type: z.literal("request_status"), id: Id, ...HUB_REQUESTS.request_status.params.shape }),
  z.object({ type: z.literal("resources_rate"), interval_s: z.int().min(1) }),
  z.object({ type: z.literal("update"), round: Id.optional(), version: Version, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ type: z.literal("addrs_changed"), addrs: z.array(z.string()), relay_addr: z.string().optional(), fingerprint: z.string() }),
  z.object({ type: z.literal("credential_rotated"), credential: z.string() }),
  z.object({ type: z.literal("closing"), reason: z.literal("hub_restarting") }),
  exactReply("launch_params", NODE_REQUESTS.launch_params.result),
  exactReply("archived_sessions", NODE_REQUESTS.archived_sessions.result),
  exactReply("cli_call", NODE_REQUESTS.cli_call.result),
]);
export type HubFrame = z.infer<typeof HubFrameSchema>;

export type ControlState = "stopped" | "connecting" | "handshaking" | "connected" | "backoff" | "outdated" | "removed";

export type WelcomeInfo = Omit<z.infer<typeof NodeWelcomeSchema>, "type">;

export type ControlInput =
  | { readonly type: "start"; readonly addrs: readonly string[]; readonly fingerprint: string }
  | { readonly type: "stop" }
  | { readonly type: "reconnect_timer" }
  | { readonly type: "ws_opened"; readonly facts: NodeFacts; readonly local?: string | undefined }
  | { readonly type: "ws_dial_failed"; readonly reason: string }
  | { readonly type: "ws_closed"; readonly reason?: string }
  | { readonly type: "hub_message"; readonly message: HubFrame };

export type ControlOutput =
  | { readonly type: "dial"; readonly addrs: readonly string[]; readonly fingerprint: string }
  | { readonly type: "close_ws"; readonly reason: string }
  | { readonly type: "close_all_links" }
  | { readonly type: "schedule_reconnect"; readonly delayMs: number }
  | { readonly type: "cancel_reconnect" }
  | { readonly type: "send"; readonly message: NodeToHub }
  | { readonly type: "connected"; readonly welcome: WelcomeInfo }
  | { readonly type: "disconnected"; readonly reason?: string }
  | { readonly type: "open_link"; readonly link: string; readonly kind: "bridge" | "store" }
  | { readonly type: "close_link"; readonly link: string }
  | { readonly type: "resources_rate"; readonly interval_s: number }
  | { readonly type: "op_call"; readonly id: string; readonly op: NodeOpName; readonly params: JsonValue; readonly request_id?: string }
  | { readonly type: "request_status"; readonly id: string; readonly request_ids: readonly string[] }
  | { readonly type: "persist_hub"; readonly relay_addr?: string; readonly addrs: readonly string[]; readonly fingerprint: string }
  | { readonly type: "persist_credential"; readonly credential: string }
  | { readonly type: "update_requested"; readonly round?: string; readonly version: string; readonly sha256: string }
  | { readonly type: "outdated"; readonly min_version: string }
  | { readonly type: "removed" }
  | { readonly type: "reply"; readonly id: string; readonly ok: true; readonly result: unknown }
  | { readonly type: "reply"; readonly id: string; readonly ok: false; readonly error: NodeError };

export class ControlLinkMachine {
  #state: ControlState = "stopped";
  #addrs: string[] = [];
  #fingerprint = "";
  #local: string | undefined;
  #attempt = 0;
  #closingReason: "hub_restarting" | undefined;
  #welcome: WelcomeInfo | undefined;

  get state(): ControlState {
    return this.#state;
  }

  get welcome(): WelcomeInfo | undefined {
    return this.#welcome;
  }

  handle(input: ControlInput): ControlOutput[] {
    switch (input.type) {
      case "start":
        return this.#onStart(input.addrs, input.fingerprint);
      case "stop":
        return this.#onStop();
      case "reconnect_timer":
        return this.#onReconnectTimer();
      case "ws_opened":
        this.#local = input.local;
        return this.#onWsOpened(input.facts);
      case "ws_dial_failed":
        return this.#onDialFailed();
      case "ws_closed":
        return this.#onWsClosed(input.reason);
      case "hub_message":
        return this.#onHubMessage(input.message);
    }
  }

  #onStart(addrs: readonly string[], fingerprint: string): ControlOutput[] {
    if (addrs.length === 0) return [];
    this.#addrs = [...addrs];
    this.#fingerprint = fingerprint;
    this.#attempt = 0;
    this.#closingReason = undefined;
    this.#welcome = undefined;
    return this.#beginDial();
  }

  #onStop(): ControlOutput[] {
    if (this.#state === "stopped") return [];
    const wasConnected = this.#state === "connected";
    const hadSocket = this.#state === "connecting" || this.#state === "handshaking" || this.#state === "connected";
    this.#state = "stopped";
    this.#welcome = undefined;
    this.#closingReason = undefined;
    const out: ControlOutput[] = [{ type: "cancel_reconnect" }, { type: "close_all_links" }];
    if (hadSocket) out.push({ type: "close_ws", reason: "stopped" });
    if (wasConnected) out.push({ type: "disconnected", reason: "stopped" });
    return out;
  }

  #onReconnectTimer(): ControlOutput[] {
    if (this.#state !== "backoff") return [];
    return this.#beginDial();
  }

  #onWsOpened(facts: NodeFacts): ControlOutput[] {
    if (this.#state !== "connecting") return [];
    this.#state = "handshaking";
    return [
      {
        type: "send",
        message: {
          type: "hello",
          protocol: { min: NODE_PROTOCOL_MIN, max: NODE_PROTOCOL_MAX },
          ...facts,
          topic_homes: true,
        },
      },
    ];
  }

  #onDialFailed(): ControlOutput[] {
    if (this.#state !== "connecting") return [];
    return this.#enterBackoff();
  }

  #onWsClosed(reason?: string): ControlOutput[] {
    if (this.#state === "stopped" || this.#state === "outdated" || this.#state === "removed") return [];
    const wasConnected = this.#state === "connected";
    this.#welcome = undefined;
    const out: ControlOutput[] = [{ type: "close_all_links" }];
    if (wasConnected) out.push({ type: "disconnected", ...(reason === undefined ? {} : { reason }) });
    out.push(...this.#enterBackoff());
    return out;
  }

  #onHubMessage(message: HubFrame): ControlOutput[] {
    switch (message.type) {
      case "welcome":
        return this.#onWelcome(message);
      case "node_outdated":
        this.#state = "outdated";
        return [{ type: "cancel_reconnect" }, { type: "close_all_links" }, { type: "close_ws", reason: "node_outdated" }, { type: "outdated", min_version: message.min_version }];
      case "node_removed":
        this.#state = "removed";
        return [{ type: "cancel_reconnect" }, { type: "close_all_links" }, { type: "close_ws", reason: "node_removed" }, { type: "removed" }];
      case "link_open":
        return [{ type: "open_link", link: message.link, kind: message.kind }];
      case "link_close":
        return [{ type: "close_link", link: message.link }];
      case "resources_rate":
        return [{ type: "resources_rate", interval_s: message.interval_s }];
      case "addrs_changed":
        return this.#updateAddresses(message.addrs, message.fingerprint, message.relay_addr);
      case "credential_rotated":
        return [{ type: "persist_credential", credential: message.credential }];
      case "closing":
        this.#closingReason = message.reason;
        return [];
      case "op_call":
        return [
          {
            type: "op_call",
            id: message.id,
            op: message.op,
            params: message.params,
            ...(message.request_id === undefined ? {} : { request_id: message.request_id }),
          },
        ];
      case "request_status":
        return [{ type: "request_status", id: message.id, request_ids: message.request_ids }];
      case "update":
        return [
          {
            type: "update_requested",
            ...(message.round === undefined ? {} : { round: message.round }),
            version: message.version,
            sha256: message.sha256,
          },
        ];
      case "launch_params_result":
      case "archived_sessions_result":
      case "cli_call_result":
        return message.ok ? [{ type: "reply", id: message.id, ok: true, result: message.result }] : [{ type: "reply", id: message.id, ok: false, error: message.error }];
    }
  }

  #updateAddresses(addrs: string[], fingerprint: string, relayAddr?: string): ControlOutput[] {
    // The host keeps its published port. A starting container may know only its own loopback.
    const local = this.#welcome?.report_host_addresses && this.#local;
    const usable = addrs.filter((addr) => addr.trim() && (!this.#welcome?.report_host_addresses || local || !isLoopbackEndpoint(addr)));
    if (usable.length && (local || !usable.every(isLoopbackEndpoint))) this.#addrs = local ? [local] : [...new Set(usable)];
    else if (fingerprint === this.#fingerprint) return [];
    this.#fingerprint = fingerprint;
    return [{ type: "persist_hub", addrs: this.#addrs, ...(relayAddr && this.#addrs.includes(relayAddr) && { relay_addr: relayAddr }), fingerprint }];
  }

  #onWelcome(message: Extract<HubFrame, { type: "welcome" }>): ControlOutput[] {
    if (this.#state !== "handshaking") return [];
    this.#state = "connected";
    this.#attempt = 0;
    this.#closingReason = undefined;
    const { type: _type, ...welcome } = message;
    this.#welcome = welcome;
    return [...this.#updateAddresses(message.addrs, this.#fingerprint, message.relay_addr), { type: "connected", welcome }, { type: "resources_rate", interval_s: message.resources_interval_s }];
  }

  #beginDial(): ControlOutput[] {
    if (this.#addrs.length === 0) return [];
    this.#state = "connecting";
    return [{ type: "dial", addrs: this.#addrs, fingerprint: this.#fingerprint }];
  }

  #enterBackoff(): ControlOutput[] {
    this.#state = "backoff";
    const delayMs = this.#computeBackoffMs();
    this.#attempt += 1;
    return [{ type: "schedule_reconnect", delayMs }];
  }

  #computeBackoffMs(): number {
    if (this.#closingReason === "hub_restarting") {
      this.#closingReason = undefined;
      return NODE_RECONNECT_INITIAL_MS;
    }
    const exp = Math.min(this.#attempt, 10);
    return Math.min(NODE_RECONNECT_MAX_MS, NODE_RECONNECT_INITIAL_MS * 2 ** exp);
  }
}
