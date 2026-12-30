// `cove hub setup` (docs/architecture/deployment.md “Pairing and authentication”, boundary.md): the hub's side, reached through the
// admin socket. Makes the domain once: its name, how the recovery key is made, and the device the hub runs on; then
// gives a one-time pairing code for the first client and one-time join token for that device's node (direct install:
// `cove hub setup --join-local` joins the local node with it at once; Docker: it prints the install command for the
// host). Running it again leaves the domain and recovery key intact and can issue a new join token.
import { connectLink } from "../../ops/index.js";
import { SQL_STATE, type SqlDatabase, type SqlRunner, sqlStateOf } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { JOIN_CODE_TTL_MS, PAIRING_CODE_TTL_MS, RECOVERY_PASSPHRASE_MIN_LENGTH } from "../../shared/constants.js";
import { issueCode } from "../auth/one-time.js";
import { decodeRecoveryKey, encodeRecoveryKey, passphraseRecoveryKey, type RecoveryKey, randomRecoveryKey } from "../backup/key-bundle.js";
import { hubDevice, insertDevice } from "../db/repos/devices.js";
import { getNode } from "../db/repos/nodes.js";
import { insertRetainedProfile } from "../db/repos/profile.js";
import { insertSettings, readSettings } from "../db/repos/settings.js";
import { domainName, initialSettings } from "../domain/settings.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { SetupDone, SetupRequest } from "./protocol.js";

export type { SetupDone, SetupRequest } from "./protocol.js";

const RECOVERY_KEY_BYTES = 32;
const SALT_BYTES = 16;

/** The recovery key file in the data directory (mode 600). */
export interface RecoveryKeyFile {
  read(): Promise<Uint8Array | undefined>;
  write(bytes: Uint8Array): Promise<void>;
}

export interface SetupDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly hub: { readonly id: string; readonly addrs: readonly string[]; readonly lan_first?: boolean | undefined; readonly fingerprint: string; readonly install?: "direct" | "docker" };
  readonly dockerHostOnline?: boolean;
  /** Where backups go until the domain setting is changed (`backups/` in the data directory). */
  readonly backupPath: string;
  readonly recoveryKeyFile: RecoveryKeyFile;
}

interface Checked {
  readonly name: string;
}

function check(req: SetupRequest): Outcome<Checked> {
  const name = domainName(req.domain_name);
  if (!name.ok) return name;
  if (req.device.name.trim() === "") return refuse("invalid_params");
  if (req.recovery.method === "passphrase" && [...req.recovery.passphrase].length < RECOVERY_PASSPHRASE_MIN_LENGTH) return refuse("invalid_params");
  return ok({ name: name.value });
}

export async function setupDomain(deps: SetupDeps, req: SetupRequest | undefined): Promise<Outcome<SetupDone>> {
  if ((await readSettings(deps.db)) !== undefined) return ok(await again(deps));
  if (req === undefined) return refuse("invalid_params");
  const checked = check(req);
  if (!checked.ok) return checked;
  const recovery = await recoveryKey(deps, req.recovery);
  let codes: { readonly pairing: string; readonly join: string };
  try {
    codes = await deps.db.transaction((tx) => makeDomain(deps, tx, { ...checked.value, req, method: recovery.header.method }));
  } catch (error) {
    // Another `setup` made it meanwhile. A unique violation with nothing to read back is this attempt's own:
    // it failed, and says so instead of pretending the domain exists.
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation && (await readSettings(deps.db)) !== undefined) return ok(await again(deps));
    throw error;
  }
  const shown = recovery.header.method === "random" ? { recovery_key: Buffer.from(recovery.key).toString("base64url") } : {};
  return ok({ already: false, hub_id: deps.hub.id, link: linkOf(deps, codes.pairing), ...shown, join_token: codes.join });
}

function linkOf(deps: SetupDeps, code: string | undefined): string {
  return connectLink({ hub_id: deps.hub.id, addrs: [...deps.hub.addrs], ...(deps.hub.lan_first && { lan_first: true }), fingerprint: deps.hub.fingerprint, ...(code === undefined ? {} : { code }) });
}

/** The recovery key: the file's when an earlier run wrote one, otherwise a new one, written before anything else. */
async function recoveryKey(deps: SetupDeps, wanted: SetupRequest["recovery"]): Promise<RecoveryKey> {
  const existing = await deps.recoveryKeyFile.read();
  if (existing !== undefined) return decodeRecoveryKey(existing);
  const made = wanted.method === "random" ? randomRecoveryKey(deps.randomBytes(RECOVERY_KEY_BYTES)) : passphraseRecoveryKey(wanted.passphrase, deps.randomBytes(SALT_BYTES));
  await deps.recoveryKeyFile.write(encodeRecoveryKey(made));
  return made;
}

interface Making extends Checked {
  readonly req: SetupRequest;
  readonly method: "random" | "passphrase";
}

/** In the lock order: domain_settings → devices → one_time_tokens → domain_profiles. */
async function makeDomain(deps: SetupDeps, tx: SqlRunner, m: Making): Promise<{ readonly pairing: string; readonly join: string }> {
  const now = deps.clock.now();
  const { device } = m.req;
  await insertSettings(tx, initialSettings({ name: m.name, backup_path: deps.backupPath, recovery: m.method }), now);
  await insertDevice(
    tx,
    {
      id: deps.newId(),
      name: device.name.trim(),
      hardware_id: device.hardware_id ?? null,
      platform: device.platform,
      arch: device.arch,
      os_version: device.os_version,
      model: device.model,
      is_hub: true,
    },
    now,
  );
  const pairing = await issueCode(tx, deps, "pairing", PAIRING_CODE_TTL_MS, now);
  const join = await issueHostJoin(tx, deps, now);
  await insertRetainedProfile(tx, m.name, now);
  return { pairing: pairing.code, join: join.code };
}

/** A container's hardware ID need not match its host. Only a signed-in host proves that role. */
async function again(deps: SetupDeps): Promise<SetupDone> {
  const done = { already: true, hub_id: deps.hub.id, link: linkOf(deps, undefined) };
  if (deps.hub.install === "docker") {
    if (deps.dockerHostOnline) return done;
  } else {
    const device = await hubDevice(deps.db);
    if (device === undefined) return done;
    const node = await getNode(deps.db, device.id);
    if (node !== undefined && node.removed_at === null) return done;
  }
  const now = deps.clock.now();
  const issued = await deps.db.transaction((tx) => issueHostJoin(tx, deps, now));
  return { ...done, join_token: issued.code };
}

function issueHostJoin(tx: SqlRunner, deps: SetupDeps, now: Date) {
  return issueCode(tx, deps, deps.hub.install === "docker" ? "docker_join" : "node_join", JOIN_CODE_TTL_MS, now);
}
