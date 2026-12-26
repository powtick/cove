import type { StoreWrite } from "@agent-bridge/bridge";
import type { SqlRunner, SqlValue } from "../../../platform/db.js";

/** Bound each VALUES list to at most 6144 parameters, even for a whole history replay. */
export const BATCH_WRITES = 1024;

type Row = readonly SqlValue[];
type StreamRow = readonly [session: string, seq: number, ...rest: SqlValue[]];
export type DataWrite = Exclude<StoreWrite, { type: "begin_epoch" }>;

// The VALUES list in a SELECT needs explicit types, including bytea when every entry is a resize.
const STREAMS = {
  raw: { table: "abp_raw", name: "raw record", columns: "session, seq, record", types: ["text", "bigint", "text"], scope: "session = $1" },
  term: { table: "abp_term", name: "terminal entry", columns: "session, seq, entry, bytes", types: ["text", "bigint", "text", "bytea"], scope: "session = $1" },
  events: { table: "abp_events", name: "event", columns: "session, seq, epoch, envelope", types: ["text", "bigint", "integer", "text"], scope: "session = $1 and epoch = $3" },
} as const;

/** Only placeholders and the store's own column types go into the SQL. */
function values(rows: readonly Row[], types?: readonly string[]): string {
  let index = 0;
  return rows.map((row) => `(${row.map((_, i) => `$${++index}${types ? `::${types[i]}` : ""}`).join(",")})`).join(",");
}

/** The first row must follow the locked stream's tail. The rest must follow one another in input order. */
async function append(tx: SqlRunner, stream: keyof typeof STREAMS, rows: StreamRow[]): Promise<void> {
  const first = rows[0];
  if (!first) return;
  const { table, name, columns, types, scope } = STREAMS[stream];
  let previous: number | undefined;
  for (const [, seq] of rows) {
    if (previous !== undefined && seq <= previous) throw new Error(`${name} seq ${seq} does not follow ${previous}`);
    previous = seq;
  }
  const { rows: tail } = await tx.query<{ seq: string }>(
    `with tail as (select max(seq) as seq from ${table} where ${scope}),
      appended as (
        insert into ${table} (${columns})
        select ${columns} from (values ${values(rows, types)}) as incoming (${columns})
        where not exists (select from tail where seq >= $2::bigint)
      )
      select seq from tail where seq >= $2::bigint`,
    rows.flat(),
  );
  if (tail[0]) throw new Error(`${name} seq ${first[1]} does not follow ${tail[0].seq}`);
}

async function upsert(tx: SqlRunner, entries: Map<string, Row>, table: string, keys: string, fields: string[]): Promise<void> {
  if (!entries.size) return;
  const rows = [...entries.values()];
  const update = fields.map((field) => `${field} = excluded.${field}`).join(", ");
  await tx.query(`insert into ${table} (${keys}, ${fields.join(", ")}) values ${values(rows)} on conflict (${keys}) do update set ${update}`, rows.flat());
}

/** One session between epoch changes. A Map keeps the first insertion position for seq_id and the
 * last value for each key. PostgreSQL cannot update the same key twice in one ON CONFLICT. */
export async function writeRows(tx: SqlRunner, writes: readonly DataWrite[]): Promise<void> {
  if (!writes.length) return;
  const raw: StreamRow[] = [];
  const term: StreamRow[] = [];
  const events: StreamRow[] = [];
  const cursors = new Map<string, Row>();
  const turns = new Map<string, Row>();
  const items = new Map<string, Row>();
  const interactions = new Map<string, Row>();
  for (const write of writes) {
    const { session } = write;
    switch (write.type) {
      case "store_raw":
        raw.push([session, write.record.seq, JSON.stringify(write.record)]);
        break;
      case "store_term": {
        const entry = write.entry;
        if (entry.kind === "output") {
          const { bytes, ...rest } = entry;
          term.push([session, entry.seq, JSON.stringify(rest), bytes]);
        } else {
          term.push([session, entry.seq, JSON.stringify(entry), null]);
        }
        break;
      }
      case "store_event":
        events.push([session, write.envelope.seq, write.envelope.epoch, JSON.stringify(write.envelope)]);
        break;
      case "store_cursor":
        cursors.set(write.path, [session, write.path, JSON.stringify(write.cursor)]);
        break;
      case "store_turn": {
        const { epoch, turn } = write;
        turns.set(`${epoch}:${turn.id}`, [session, epoch, turn.id, turn.pos, JSON.stringify(turn)]);
        break;
      }
      case "store_item": {
        const { epoch, item } = write;
        items.set(`${epoch}:${item.id}`, [session, epoch, item.id, item.turn, item.pos, JSON.stringify(item)]);
        break;
      }
      case "store_interaction": {
        const { epoch, interaction } = write;
        interactions.set(`${epoch}:${interaction.id}`, [session, epoch, interaction.id, interaction.turn ?? null, JSON.stringify(interaction)]);
        break;
      }
    }
  }

  await append(tx, "raw", raw);
  await append(tx, "term", term);
  await append(tx, "events", events);
  await upsert(tx, cursors, "abp_cursors", "session, path", ["cursor"]);
  await upsert(tx, turns, "abp_turns", "session, epoch, id", ["pos", "turn"]);
  await upsert(tx, items, "abp_items", "session, epoch, id", ["turn", "pos", "item"]);
  await upsert(tx, interactions, "abp_interactions", "session, epoch, id", ["turn", "interaction"]);
}
