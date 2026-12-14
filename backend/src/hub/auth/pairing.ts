// `POST /auth/pair` and `_cove/client/create_pairing` (docs/architecture/api.md §5.1, §3.4): a one-time code
// becomes this client's long-lived credential. Rate-limited per source address. The device, client and
// credential changes commit together with consumption of the locked token.
import type * as z from "zod";

import type { CoveClientInfoSchema } from "../../ops/index.js";
import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { PAIRING_CODE_TTL_MS, SECRET_BYTES } from "../../shared/constants.js";
import { olderThan } from "../../shared/version.js";
import { getClient, insertClient, reuseClient } from "../db/repos/clients.js";
import { insertCredential, revokeClientCredentials } from "../db/repos/credentials.js";
import { activeByHardware, latestRemovedByHardware, lockDevice } from "../db/repos/devices.js";
import { readSettings } from "../db/repos/settings.js";
import { findToken, type TokenIssuer, useToken } from "../db/repos/tokens.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { canRevive, type DevicePick, type DeviceRow, pickByHardware } from "./device-pick.js";
import { applyDevicePick, lockEnrollment, takenFor } from "./device-rows.js";
import type { AddressLimiter } from "./limiter.js";
import { issueCode } from "./one-time.js";
import { hashSecret, makeSecret } from "./secrets.js";

type ClientInfo = z.infer<typeof CoveClientInfoSchema>;
type ClientKind = "desktop" | "ios";

export interface PairingDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly minClient: { readonly desktop: string; readonly ios: string };
}

interface PairRequest {
  readonly code: string;
  readonly client: ClientInfo;
  /** Source address of the request. */
  readonly address: string;
}

interface Paired {
  readonly issuer?: TokenIssuer;
  readonly credential: string;
  readonly client_id: string;
  readonly device_id: string;
}

/** A one-time pairing code and when it dies; only its hash is stored. */
export async function createPairingCode(deps: Pick<PairingDeps, "db" | "clock" | "newId" | "randomBytes">, issuer?: TokenIssuer): Promise<{ readonly code: string; readonly expires_at: Date }> {
  const now = deps.clock.now();
  return deps.db.transaction((tx) => issueCode(tx, { ...deps, issuer }, "pairing", PAIRING_CODE_TTL_MS, now));
}

/** The client row a `client_id` names, with its device. */
interface PreviousClient {
  readonly id: string;
  readonly device: DeviceRow;
}

export async function pair(deps: PairingDeps, limiter: AddressLimiter, req: PairRequest): Promise<Outcome<Paired>> {
  if (req.client.kind !== "desktop" && req.client.kind !== "ios") return refuse("invalid_params");
  // There is no domain to pair with before `cove hub setup`; no code can exist then either.
  if ((await readSettings(deps.db)) === undefined) return refuse("setup_not_done");
  const kind: ClientKind = req.client.kind === "ios" ? "ios" : "desktop";
  const nowMs = deps.clock.now().getTime();
  const min = deps.minClient[kind];
  if (olderThan(req.client.app_version, min)) return refuse("client_outdated", { min_version: min });
  const verdict = limiter.check(req.address, nowMs);
  if (!verdict.ok) return refuse("rate_limited", { retry_after_s: verdict.retry_after_s });
  const outcome = await refusal(() => deps.db.transaction((tx) => register(deps, tx, req, kind)));
  if (outcome.ok) limiter.succeed(req.address);
  else if (outcome.error === "code_invalid") limiter.fail(req.address, nowMs);
  return outcome;
}

async function register(deps: PairingDeps, tx: SqlRunner, req: PairRequest, kind: ClientKind): Promise<Outcome<Paired>> {
  const now = deps.clock.now();
  const token = await findToken(tx, "pairing", hashSecret(req.code));
  if (token === undefined || token.state === "used") throw new Refused("code_invalid");
  if (Date.parse(token.expires_at) <= now.getTime()) throw new Refused("code_expired");
  const client = req.client;
  await lockEnrollment(tx);
  const previous = await previousClient(tx, client.client_id);
  const active = client.hardware_id === undefined ? undefined : await activeByHardware(tx, client.hardware_id);
  const removed = client.hardware_id === undefined || active !== undefined ? undefined : await latestRemovedByHardware(tx, client.hardware_id);
  const taken = await takenFor(tx, [client.device_name.trim() || "Device", previous?.device.name, removed?.name]);
  const devicePick = previous === undefined ? byHardware(client, active, removed, taken) : previousDevice(client, previous, taken, active);
  const clientId = previous === undefined ? deps.newId() : previous.id;
  const facts = { platform: client.platform, os_version: client.os_version, model: client.model };
  const deviceId = await applyDevicePick(tx, devicePick, facts, deps.newId, now);
  if (previous === undefined) {
    await insertClient(tx, { id: clientId, device_id: deviceId, kind, app_version: client.app_version }, now);
  } else {
    await reuseClient(tx, { id: clientId, device_id: deviceId, app_version: client.app_version }, now);
  }
  await revokeClientCredentials(tx, clientId, now);
  const secret = makeSecret("client", deps.randomBytes(SECRET_BYTES));
  const credentialId = deps.newId();
  await insertCredential(tx, { kind: "client", id: credentialId, token_hash: hashSecret(secret), client_id: clientId }, now);
  if (!(await useToken(tx, token.id, credentialId, now))) throw new Refused("code_invalid");
  return ok({ credential: secret, client_id: clientId, device_id: deviceId, ...(token.issuer && { issuer: token.issuer }) });
}

function byHardware(client: ClientInfo, active: DeviceRow | undefined, removed: DeviceRow | undefined, taken: ReadonlySet<string>): DevicePick {
  return pickByHardware({ hardware_id: client.hardware_id, wanted_name: client.device_name, active, removed, taken_names: taken });
}

/** Pairing again with `client_id` keeps the client's device; a removed one comes back unless its name or hardware id was taken. */
function previousDevice(client: ClientInfo, previous: PreviousClient, taken: ReadonlySet<string>, active: DeviceRow | undefined): DevicePick {
  const device = previous.device;
  if (device.removed_at === null) return { kind: "use", id: device.id };
  if (canRevive(device, taken, active)) return { kind: "revive", id: device.id, name: device.name };
  return byHardware(client, active, undefined, taken);
}

async function previousClient(tx: SqlRunner, clientId: string | undefined): Promise<PreviousClient | undefined> {
  if (clientId === undefined) return undefined;
  const row = await getClient(tx, clientId);
  if (row === undefined) return undefined;
  const device = await lockDevice(tx, row.device_id);
  return device === undefined ? undefined : { id: row.id, device };
}
