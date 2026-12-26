import type { OpParams } from "../../../ops/index.js";
import { PUSH_OPS } from "../../../ops/push.js";
import type { ApnsRegistration } from "../../../platform/apns.js";
import type { SecretBox } from "../../../platform/crypto.js";
import type { SqlDatabase, SqlRow, SqlRunner } from "../../../platform/db.js";
import { validPushKey } from "../../../platform/push-encryption.js";
import type { Clock } from "../../../shared/clock.js";
import { ok, refuse } from "../../outcome.js";
import type { Target } from "./notification-model.js";
import { flag, iso, text } from "./row.js";

export async function registerPush(deps: { db: SqlDatabase; box: SecretBox; newId: () => string; clock: Clock }, client: string, p: OpParams<"push/register">) {
  const { db, box } = deps;
  const pub = Buffer.from(p.public_key, "base64");
  if (!validPushKey(pub)) return refuse("invalid_params");
  const token = p.token.toLowerCase();
  const sealed = box.seal(client, token);
  const hash = box.requestFingerprint("apns-token", token);
  return db.transaction(async (tx) => {
    const who = await tx.query("select kind from clients where id=$1 and revoked_at is null for update", [client]);
    if (who.rows[0]?.kind !== "ios") return refuse("forbidden");
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [Buffer.from(hash).toString("hex")]);
    const moved = await tx.query("delete from push_registrations where environment=$1 and token_hash=$2 and client_id<>$3 returning client_id", [p.environment, hash, client]);
    const previous = moved.rows[0];
    if (previous) await tx.query("delete from notification_deliveries where client_id=$1", [text(previous, "client_id")]);
    await tx.query(
      `insert into push_registrations (client_id,generation,token_hash,token_ciphertext,token_nonce,environment,public_key,key_id,created_at,updated_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) on conflict (client_id) do update set
      generation=excluded.generation, token_hash=excluded.token_hash, token_ciphertext=excluded.token_ciphertext, token_nonce=excluded.token_nonce,
      environment=excluded.environment, public_key=excluded.public_key, key_id=excluded.key_id, updated_at=excluded.updated_at`,
      [client, deps.newId(), hash, sealed.ciphertext, sealed.nonce, p.environment, pub, p.key_id, deps.clock.now().toISOString()],
    );
    return ok({ result: {} });
  });
}

export async function forgetPushClient(tx: SqlRunner, client: string): Promise<void> {
  await tx.query("delete from push_registrations where client_id=$1", [client]);
  await tx.query("delete from notification_deliveries where client_id=$1", [client]);
}

function preferences(r: SqlRow) {
  return { pending: flag(r, "notify_pending"), done: flag(r, "notify_done"), error: flag(r, "notify_error"), sound: flag(r, "notify_sound") };
}

export async function pushTargets(tx: SqlRunner): Promise<Target[]> {
  const { rows } = await tx.query(`select c.id,c.kind,c.notify_pending,c.notify_done,c.notify_error,c.notify_sound from clients c
    left join push_registrations r on r.client_id=c.id where c.revoked_at is null and (c.kind='desktop' or r.client_id is not null) order by c.id`);
  return rows.map((r) => ({
    id: text(r, "id"),
    platform: r.kind === "ios" ? "ios" : "desktop",
    prefs: preferences(r),
  }));
}

export async function pushRegistration(db: SqlRunner, box: SecretBox, client: string): Promise<(ApnsRegistration & { generation: string; at: number; prefs: Target["prefs"] }) | undefined> {
  const row = (
    await db.query(
      "select r.generation,r.token_ciphertext,r.token_nonce,r.environment,r.public_key,r.key_id,r.updated_at,c.notify_pending,c.notify_done,c.notify_error,c.notify_sound from push_registrations r join clients c on c.id=r.client_id where c.revoked_at is null and r.client_id=$1",
      [client],
    )
  ).rows[0];
  if (!row) return undefined;
  const bytes = (name: string) => {
    const value = row[name];
    if (!(value instanceof Uint8Array)) throw new Error("invalid_push_registration");
    return value;
  };
  const token = box.open(client, { ciphertext: bytes("token_ciphertext"), nonce: bytes("token_nonce") });
  if (!token) throw new Error("invalid_push_registration");
  return {
    prefs: preferences(row),
    token,
    environment: PUSH_OPS["push/register"].params.shape.environment.parse(row.environment),
    public_key: bytes("public_key"),
    key_id: text(row, "key_id"),
    generation: text(row, "generation"),
    at: Date.parse(iso(row, "updated_at")),
  };
}
