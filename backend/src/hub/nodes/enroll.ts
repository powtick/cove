// `POST /node/join` (docs/architecture/api.md §5.2): read the token and its issuer under lock. The final
// guarded update consumes it in the same transaction as the device, node and credential writes.
import type * as z from "zod";

import type { NODE_ROUTES } from "../../ops/index.js";
import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { NODE_PROTOCOL_MIN, SECRET_BYTES } from "../../shared/constants.js";
import { applyDevicePick, lockEnrollment, takenFor } from "../auth/device-rows.js";
import type { AddressLimiter } from "../auth/limiter.js";
import { hashSecret, makeSecret, secretKind } from "../auth/secrets.js";
import { insertCredential, revokeNodeCredentials } from "../db/repos/credentials.js";
import { activeByHardware, type DeviceFacts, latestRemovedByHardware } from "../db/repos/devices.js";
import { getNode, insertNode, type NodeRow, reviveNode } from "../db/repos/nodes.js";
import { findToken, type TokenIssuer, useToken } from "../db/repos/tokens.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { decideJoin, type JoinDecision } from "./join.js";

type JoinRoute = (typeof NODE_ROUTES)["POST /node/join"];
export type JoinRequest = z.infer<JoinRoute["request"]>;
export type Joined = z.infer<JoinRoute["response"]>;
type Enrollment = Joined & { readonly issuer?: TokenIssuer };

export interface EnrollDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  /** Join attempts, counted per source address. */
  readonly limiter: AddressLimiter;
  /** What the node pins and dials. */
  readonly hub: Joined["hub"];
}

export async function enrollNode(deps: EnrollDeps, req: JoinRequest, address: string): Promise<Outcome<Enrollment>> {
  const nowMs = deps.clock.now().getTime();
  const verdict = deps.limiter.check(address, nowMs);
  if (!verdict.ok) return refuse("rate_limited", { retry_after_s: verdict.retry_after_s });
  const install = req.install === "docker" ? "docker" : req.install === "direct" ? "direct" : undefined;
  if (install === undefined) return refuse("invalid_params");
  const secret = makeSecret(secretKind(req.token) === "docker_join" ? "docker_node" : "node", deps.randomBytes(SECRET_BYTES));
  const outcome = await refusal(() => deps.db.transaction((tx) => enrollTx(deps, tx, { req, install, secret })));
  if (outcome.ok) deps.limiter.succeed(address);
  else if (outcome.error === "token_expired" || outcome.error === "token_used") deps.limiter.fail(address, nowMs);
  return outcome;
}

interface Enrolling {
  readonly req: JoinRequest;
  readonly install: "docker" | "direct";
  readonly secret: string;
}

async function enrollTx(deps: EnrollDeps, tx: SqlRunner, { req, install, secret }: Enrolling): Promise<Outcome<Enrollment>> {
  const now = deps.clock.now();
  const token = await findToken(tx, "node_join", hashSecret(req.token));
  await lockEnrollment(tx);
  const active = req.hardware_id === undefined ? undefined : await activeByHardware(tx, req.hardware_id);
  const removed = req.hardware_id === undefined || active !== undefined ? undefined : await latestRemovedByHardware(tx, req.hardware_id);
  const nodes = new Map<string, NodeRow>();
  for (const d of [active, removed]) {
    const n = d === undefined ? undefined : await getNode(tx, d.id);
    if (d !== undefined && n !== undefined) nodes.set(d.id, n);
  }
  const decision = decideJoin({
    token: token === undefined ? undefined : { ...token, expires_at_ms: Date.parse(token.expires_at) },
    now_ms: now.getTime(),
    hostname: req.hostname,
    hardware_id: req.hardware_id,
    active_by_hardware: active,
    removed_by_hardware: removed,
    taken_names: await takenFor(tx, [req.hostname.trim() || "Device", removed?.name]),
    node_of: (id) => {
      const n = nodes.get(id);
      return n === undefined ? undefined : { host_id: n.host_id, removed: n.removed_at !== null };
    },
    new_ids: { host: deps.newId(), credential: deps.newId() },
  });
  if (!decision.ok) return refuse(decision.error);
  const facts: DeviceFacts = { platform: req.platform, arch: req.arch, os_version: req.os_version, model: req.model };
  const deviceId = await applyDevicePick(tx, decision.device, facts, deps.newId, now);
  await applyNode(tx, decision, { device_id: deviceId, version: req.node_version, protocol: NODE_PROTOCOL_MIN, install }, now);
  await insertCredential(tx, { kind: "node", id: decision.credential, token_hash: hashSecret(secret), node_device_id: deviceId }, now);
  if (token === undefined || !(await useToken(tx, token.id, decision.credential, now))) throw new Refused("token_used");
  return ok({ credential: secret, device_id: deviceId, host_id: decision.node.host_id, hub: deps.hub, ...(token.issuer && { issuer: token.issuer }) });
}

type Planned = Extract<JoinDecision, { ok: true }>;

async function applyNode(tx: SqlRunner, decision: Planned, node: { device_id: string; version: string; protocol: number; install: "docker" | "direct" }, now: Date): Promise<void> {
  if (decision.node.kind === "create") {
    await insertNode(tx, { ...node, host_id: decision.node.host_id }, now);
    return;
  }
  if (decision.node.was_active) await revokeNodeCredentials(tx, node.device_id, now);
  await reviveNode(tx, node, now);
}
