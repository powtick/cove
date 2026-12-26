import { modelIdentity } from "../../ops/model-identity.js";
import { ModelFields, type ProviderModel } from "../../ops/types/provider.js";
import type { SqlRow, SqlRunner } from "../../platform/db.js";
import { first, flag, int, json, text, textOrNull } from "../db/repos/row.js";

const COLUMNS = ["id", "provider_id", "name", "context_window", "efforts", "default_effort", "image_input", "other", "version"].map((c) => `m.${c}`).join(", ");

function modelOf(row: SqlRow): ProviderModel {
  const other = textOrNull(row, "other");
  return {
    id: text(row, "id"),
    provider: text(row, "provider_id"),
    name: text(row, "name"),
    context_window: int(row, "context_window"),
    efforts: ModelFields.shape.efforts.parse(json(row, "efforts")),
    default_effort: textOrNull(row, "default_effort"),
    image_input: flag(row, "image_input"),
    ...(other === null ? {} : { other }),
    version: int(row, "version"),
  };
}

export async function getModel(db: SqlRunner, id: string): Promise<ProviderModel | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from provider_models m where id=$1 and removed_at is null`, [id])).rows);
  return row && modelOf(row);
}

export async function selectedModel(db: SqlRunner, provider: string, name?: string): Promise<ProviderModel | undefined> {
  const row = first(
    (await db.query(`select ${COLUMNS} from provider_models m where provider_id=$1 and ($2::text is null or name=$2) and removed_at is null order by id limit 1`, [provider, name ?? null])).rows,
  );
  return row && modelOf(row);
}

export async function listModels(db: SqlRunner, provider?: string, after?: string, limit?: number): Promise<ProviderModel[]> {
  const rows = await db.query(
    `select ${COLUMNS} from provider_models m join providers p on m.provider_id=p.id where m.removed_at is null and p.removed_at is null
    and ($1::text is null or m.provider_id=$1) and ($2::text is null or m.id>$2) order by m.id limit $3`,
    [provider ?? null, after ?? null, limit ?? null],
  );
  return rows.rows.map(modelOf);
}

export async function saveModel(db: SqlRunner, m: ProviderModel): Promise<ProviderModel> {
  const row = first(
    (
      await db.query(
        `insert into provider_models as m (id,provider_id,name,identity,context_window,efforts,default_effort,image_input,other,version)
    values ($1,$2,$3,$4,$5,$6::text::jsonb,$7,$8,$9,1) on conflict (id) do update set name=excluded.name,identity=excluded.identity,
    context_window=excluded.context_window,efforts=excluded.efforts,default_effort=excluded.default_effort,image_input=excluded.image_input,other=excluded.other,version=m.version+1 returning ${COLUMNS}`,
        [m.id, m.provider, m.name, modelIdentity(m.name), m.context_window, JSON.stringify(m.efforts), m.default_effort, m.image_input, m.other ?? null],
      )
    ).rows,
  );
  if (!row) throw new Error("missing model write");
  return modelOf(row);
}

export async function removeModel(db: SqlRunner, id: string, now: Date): Promise<string | undefined> {
  const row = first((await db.query("update provider_models set removed_at=$2,version=version+1 where id=$1 and removed_at is null returning provider_id", [id, now.toISOString()])).rows);
  return row && text(row, "provider_id");
}
