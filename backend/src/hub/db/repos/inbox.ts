// `inbox_entries` (docs/architecture/inbox.md §5), and how far the inbox has read each session.
import { type InboxEntry, InboxEntrySchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { PushBodySchema } from "../../../shared/schemas/push.js";
import { flag, IDS, idList, int, iso, json, text, textOrNull } from "./row.js";

/** `open` and `later` are listed. `done`: the person ticked it off. `gone`: it was dealt with, or something newer took its place. */
export type EntryState = "open" | "later" | "done" | "gone";

export interface Entry {
  readonly key: string;
  readonly kind: "pending" | "error" | "done";
  readonly session?: string | undefined;
  readonly task?: string | undefined;
  readonly request: string;
  readonly occurrence: string;
  readonly revision: number;
  readonly plugin?: string | undefined;
  readonly plugin_account?: string | undefined;
  readonly plugin_name?: string | undefined;
  readonly interaction_kind?: string | undefined;
  /** The agent stands still until it is answered. */
  readonly waits: boolean;
  readonly background?: InboxEntry["background"];
  readonly reason?: string | undefined;
  readonly preview?: string | undefined;
  readonly state: EntryState;
  readonly event_at: string;
}

const KINDS = { pending: "pending", error: "error", done: "done" } as const;
const STATES = { open: "open", later: "later", done: "done", gone: "gone" } as const;

function oneOf<T extends string>(of: Readonly<Record<string, T>>, value: string): T {
  const found = of[value];
  if (found === undefined) throw new Error(`unknown inbox value ${value}`);
  return found;
}

function entryRow(r: SqlRow): Entry {
  return {
    key: text(r, "key"),
    kind: oneOf(KINDS, text(r, "kind")),
    session: textOrNull(r, "session_id") ?? undefined,
    task: textOrNull(r, "task_id") ?? undefined,
    request: text(r, "request_id"),
    occurrence: text(r, "occurrence"),
    revision: int(r, "revision"),
    plugin: textOrNull(r, "plugin_id") ?? undefined,
    plugin_account: textOrNull(r, "plugin_account") ?? undefined,
    plugin_name: textOrNull(r, "plugin_name") ?? undefined,
    interaction_kind: textOrNull(r, "interaction_kind") ?? undefined,
    waits: flag(r, "waits"),
    background: r.background ? PushBodySchema.shape.background.parse(json(r, "background")) : undefined,
    reason: textOrNull(r, "reason") ?? undefined,
    preview: textOrNull(r, "preview") ?? undefined,
    state: oneOf(STATES, text(r, "state")),
    event_at: iso(r, "event_at"),
  };
}

const COLUMNS = "key, kind, session_id, task_id, request_id, occurrence, revision, plugin_id, plugin_name, plugin_account, interaction_kind, waits, background, reason, preview, state, event_at";

/** The entries these keys name, and all that is listed for the session. */
export async function entriesFor(tx: SqlRunner, keys: readonly string[], session?: string): Promise<Map<string, Entry>> {
  const { rows } = await tx.query(`select ${COLUMNS} from inbox_entries where key in ${IDS} or (session_id = $2 and state in ('open', 'later')) order by event_at, key`, [
    idList(keys),
    session ?? null,
  ]);
  return new Map(rows.map((r) => [text(r, "key"), entryRow(r)]));
}

/** Writes them as they are now; returns their ids. */
export async function writeEntries(tx: SqlRunner, entries: readonly Entry[], newId: () => string, now: Date): Promise<string[]> {
  if (entries.length === 0) return [];
  const { rows } = await tx.query(
    `insert into inbox_entries (id, ${COLUMNS}, created_at, updated_at)
     select e.id, e.key, e.kind, e.session, e.task, e.request, e.occurrence, e.revision,e.plugin,e.plugin_name,e.plugin_account, e.interaction_kind, e.waits, e.background, e.reason, e.preview, e.state, e.event_at, $2, $2
     from jsonb_to_recordset($1::text::jsonb) as e(id text, key text, kind text, session text, task text, request text, occurrence text, revision bigint,plugin text,plugin_name text,plugin_account text, interaction_kind text, waits boolean,
       background jsonb, reason text, preview text, state text, event_at timestamptz)
     order by e.key on conflict (key) do update set kind = excluded.kind, request_id = excluded.request_id, occurrence = excluded.occurrence, revision = excluded.revision,
       plugin_id=excluded.plugin_id,plugin_name=excluded.plugin_name,plugin_account=excluded.plugin_account, interaction_kind = excluded.interaction_kind, waits = excluded.waits, background = excluded.background, reason = excluded.reason, preview = excluded.preview, state = excluded.state,
       event_at = excluded.event_at, version = inbox_entries.version + 1, updated_at = excluded.updated_at
     returning id`,
    [JSON.stringify(entries.map((entry) => ({ ...entry, id: newId() }))), now.toISOString()],
  );
  return rows.map((r) => text(r, "id"));
}

/** Changes an entry's state if it still is what the person saw. What is gone is over and stays so. */
export async function markEntry(tx: SqlRunner, entry: { readonly id: string; readonly version: number }, state: EntryState, now: Date): Promise<boolean> {
  const { count } = await tx.query(
    `update inbox_entries set state = $3, version = version + 1, updated_at = $4 where id = $1 and version = $2 and state <> 'gone'${state === "done" ? " and not waits" : ""}`,
    [entry.id, entry.version, state, now.toISOString()],
  );
  return count === 1;
}

const VIEW = `select e.id, e.version, ${COLUMNS.split(", ")
  .map((c) => `e.${c}`)
  .join(", ")}, e.event_details, p.icon as plugin_icon, s.topic_id, d.name as device,
    coalesce(t.name || ' · ' || (tr.event_data->>'title'), t.name, abp_projection(su.summary)->>'title', s.name, s.id, e.reason, 'Cove') as title, coalesce(abp_projection(su.summary)->'agent'->>'id', t.action->>'agent') as agent,
    coalesce(s.seen_at >= e.event_at, false) or coalesce(t.failure_seen_at >= e.event_at, false) as seen
  from inbox_entries e left join plugins p on p.id=e.plugin_id left join tasks t on t.id = e.task_id left join task_runs tr on tr.id=e.request_id and tr.task_id=t.id and e.kind='error' left join sessions s on s.id = e.session_id
  left join devices d on d.id = coalesce(s.node_device_id, t.action->>'device') left join abp_summaries su on su.session = s.id`;

export interface EntryView {
  readonly state: EntryState;
  readonly waits: boolean;
  readonly view: InboxEntry;
}

function viewRow(r: SqlRow): EntryView {
  const { key: _key, revision: _revision, event_at, state, ...entry } = entryRow(r);
  const topic = textOrNull(r, "topic_id");
  const device = textOrNull(r, "device");
  const agent = textOrNull(r, "agent");
  return {
    state,
    waits: entry.waits,
    view: {
      ...entry,
      id: text(r, "id"),
      ...(r.event_details != null && { event: InboxEntrySchema.shape.event.parse(json(r, "event_details")) }),
      ...(typeof r.plugin_icon === "string" && { plugin_icon: text(r, "plugin_icon") }),
      version: int(r, "version"),
      state,
      title: text(r, "title"),
      at: event_at,
      seen: flag(r, "seen"),
      ...(topic !== null && { topic }),
      ...(device !== null && { device }),
      ...(agent !== null && { agent }),
    },
  };
}

export async function entryViews(db: SqlRunner, ids: readonly string[]): Promise<EntryView[]> {
  return (await db.query(`${VIEW} where e.id in ${IDS} order by e.event_at desc, e.id desc`, [idList(ids)])).rows.map(viewRow);
}

/** What is listed, newest first, after this place. */
export async function listEntries(db: SqlRunner, after: readonly [string, string] | undefined, limit: number): Promise<InboxEntry[]> {
  const { rows } = await db.query(
    `${VIEW} where e.state in ('open', 'later') and ($1::timestamptz is null or (e.event_at, e.id) < ($1::timestamptz, $2)) order by e.event_at desc, e.id desc limit $3`,
    [after?.[0] ?? null, after?.[1] ?? null, limit],
  );
  return rows.map((r) => viewRow(r).view);
}

/** The listed entries of a session or a task, whose looks changed because the person looked at it. */
export async function listedOf(db: SqlRunner, of: { readonly session: string } | { readonly task: string }): Promise<string[]> {
  const [column, id] = "session" in of ? ["session_id", of.session] : ["task_id", of.task];
  return (await db.query(`select id from inbox_entries where ${column} = $1 and state in ('open', 'later') order by id`, [id])).rows.map((r) => text(r, "id"));
}

/** Ends the person has looked at are over; what waits, failed or was put off stays. Returns the ids. In `session`, or in all, up to where it was seen. */
export async function closeSeenEnds(db: SqlRunner, now: Date, session?: string): Promise<string[]> {
  return closeEnds(db, now, "s.seen_at >= e.event_at and ($2::text is null or s.id = $2)", session ?? null);
}

/** The ends of sessions the person has in front of them, whenever they were. */
export async function closeShownEnds(db: SqlRunner, now: Date, sessions: readonly string[]): Promise<string[]> {
  return closeEnds(db, now, "s.id in (select jsonb_array_elements_text($2::text::jsonb))", idList(sessions));
}

async function closeEnds(db: SqlRunner, now: Date, which: string, of: string | null): Promise<string[]> {
  const { rows } = await db.query(
    `update inbox_entries e set state = 'gone', version = e.version + 1, updated_at = $1 from sessions s where s.id = e.session_id and e.kind = 'done' and e.state = 'open' and ${which} returning e.id`,
    [now.toISOString(), of],
  );
  return rows.map((r) => text(r, "id"));
}

/** Forgets entries that have been over since before `before`. */
export async function deleteOldEntries(db: SqlRunner, before: Date, limit: number): Promise<number> {
  const { count } = await db.query("delete from inbox_entries where id in (select id from inbox_entries where state in ('done', 'gone') and updated_at < $1 order by updated_at, id limit $2)", [
    before.toISOString(),
    limit,
  ]);
  return count;
}

export interface ReadSession {
  readonly main: boolean;
  readonly seen_at: string | undefined;
  readonly since: string | undefined;
}

/** Moves the inbox's cursor in this session; what else it needs to know of the session comes with it. */
export async function advance(tx: SqlRunner, session: string, epoch: number, seq: number): Promise<ReadSession | undefined> {
  const { rows } = await tx.query(
    `update sessions set inbox_epoch = $2, inbox_seq = $3 where id = $1
     returning seen_at, inbox_since, exists (select 1 from session_topics t where t.main_session = sessions.id) as main`,
    [session, epoch, seq],
  );
  const r = rows[0];
  return r && { main: flag(r, "main"), seen_at: r.seen_at ? iso(r, "seen_at") : undefined, since: r.inbox_since ? iso(r, "inbox_since") : undefined };
}

/** Reset the session projection when the inbox is disabled. */
export async function forgetInbox(db: SqlRunner): Promise<void> {
  // A pending plugin decision must still be reachable when the module comes back.
  await db.query("delete from inbox_entries where interaction_kind is distinct from 'plugin' or kind <> 'pending'");
  await db.query("update sessions set inbox_epoch = null, inbox_seq = null, inbox_since = null where inbox_epoch is not null");
}
