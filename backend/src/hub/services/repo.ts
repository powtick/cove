// Public provider reads never select the encrypted payload.
import type { Provider } from "../../ops/index.js";
import type { SealedSecret } from "../../platform/crypto.js";
import type { SqlRow, SqlRunner } from "../../platform/db.js";
import { first, IDS, idList, int, iso, isoOrNull, text, textOrNull } from "../db/repos/row.js";

const PUBLIC = "id, agent, name, config_text, key_last4, created_at, version, removed_at";
export interface StoredProvider extends Provider {
  readonly removed_at: string | null;
}

function providerOf(row: SqlRow): StoredProvider {
  const hint = textOrNull(row, "key_last4");
  return {
    id: text(row, "id"),
    agent: text(row, "agent"),
    name: text(row, "name"),
    config_text: text(row, "config_text"),
    ...(hint === null ? {} : { key_last4: hint }),
    created_at: iso(row, "created_at"),
    version: int(row, "version"),
    removed_at: isoOrNull(row, "removed_at"),
  };
}
export function providerView({ removed_at: _, ...row }: StoredProvider): Provider {
  return row;
}
export async function getProvider(db: SqlRunner, id: string, lock = false): Promise<StoredProvider | undefined> {
  const row = first((await db.query(`select ${PUBLIC} from providers where id = $1${lock ? " for update" : ""}`, [id])).rows);
  return row === undefined ? undefined : providerOf(row);
}

/** CLI references prefer an exact ID, including removed providers. Selection validation owns the errors. */
export async function resolveProviderRef(db: SqlRunner, agent: string, ref: string): Promise<string> {
  const { rows } = await db.query(
    `select id from providers where id = $1 or (agent = $2 and name = $1 and removed_at is null)
     order by (id = $1) desc limit 1`,
    [ref, agent],
  );
  const row = first(rows);
  return row === undefined ? ref : text(row, "id");
}

export async function providersById(db: SqlRunner, ids: readonly string[]): Promise<Map<string, Provider>> {
  const rows = await db.query(`select ${PUBLIC} from providers where id in ${IDS} and removed_at is null`, [idList(ids)]);
  return new Map(
    rows.rows.map((row) => {
      const provider = providerView(providerOf(row));
      return [provider.id, provider];
    }),
  );
}

export async function listProviders(db: SqlRunner, after: string | undefined, limit: number, agent?: string): Promise<Provider[]> {
  const rows = await db.query(`select ${PUBLIC} from providers where removed_at is null and ($1::text is null or id > $1) and ($2::text is null or agent = $2) order by id limit $3`, [
    after ?? null,
    agent ?? null,
    limit,
  ]);
  return rows.rows.map((row) => providerView(providerOf(row)));
}

interface SecretsWrite extends SealedSecret {
  readonly hint: string | null;
}

interface ProviderWrite {
  readonly id: string;
  readonly name: string;
  readonly config_text: string;
  readonly sealed: SecretsWrite;
}

export async function insertProvider(db: SqlRunner, row: ProviderWrite & { readonly agent: string }, now: Date): Promise<StoredProvider> {
  const { id, agent, name, config_text, sealed } = row;
  const { rows } = await db.query(
    `insert into providers (id, agent, name, config_text, secrets_ciphertext, secrets_nonce, key_last4, created_at, updated_at, version)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $8, 1) returning ${PUBLIC}`,
    [id, agent, name, config_text, sealed.ciphertext, sealed.nonce, sealed.hint, now.toISOString()],
  );
  const inserted = first(rows);
  if (inserted === undefined) throw new Error("missing inserted provider");
  return providerOf(inserted);
}

export async function updateProvider(db: SqlRunner, row: ProviderWrite, now: Date): Promise<StoredProvider> {
  const { id, name, config_text, sealed } = row;
  const { rows } = await db.query(
    `update providers set name = $2, config_text = $3, updated_at = $4, version = version + 1,
     secrets_ciphertext = $5, secrets_nonce = $6, key_last4 = $7
     where id = $1 returning ${PUBLIC}`,
    [id, name, config_text, now.toISOString(), sealed.ciphertext, sealed.nonce, sealed.hint],
  );
  const updated = first(rows);
  if (updated === undefined) throw new Error("missing updated provider");
  return providerOf(updated);
}

export async function removeProvider(db: SqlRunner, id: string, now: Date): Promise<boolean> {
  const result = await db.query(
    `update providers set removed_at = $2, updated_at = $2, version = version + 1,
     secrets_ciphertext = null, secrets_nonce = null, key_last4 = null where id = $1 and removed_at is null`,
    [id, now.toISOString()],
  );
  return result.count === 1;
}

/** Reads configuration and ciphertext from the same row version, after the launch has been authorized. */
export async function getPrivateProvider(db: SqlRunner, id: string, lock = false): Promise<{ readonly row: StoredProvider; readonly sealed?: SealedSecret } | undefined> {
  const row = first((await db.query(`select ${PUBLIC}, secrets_ciphertext, secrets_nonce from providers where id = $1${lock ? " for update" : ""}`, [id])).rows);
  if (row === undefined) return undefined;
  const sealed = row.secrets_ciphertext instanceof Uint8Array && row.secrets_nonce instanceof Uint8Array ? { ciphertext: row.secrets_ciphertext, nonce: row.secrets_nonce } : undefined;
  return { row: providerOf(row), ...(sealed === undefined ? {} : { sealed }) };
}
