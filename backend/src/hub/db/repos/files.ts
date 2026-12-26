// `files`, `uploads`, `file_uses` (docs/architecture/tables.md): attachment content by hash, one row per upload with
// its resume offset, and what uses which content, a session or the domain (that decides who may read it and when it can go).
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { UNSENT_UPLOAD_TTL_MS } from "../../../shared/constants.js";
import { first, IDS, idList, int, isoOrNull, text, textOrNull } from "./row.js";

export interface UploadRow {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly received: number;
  /** Set once the last byte is in. */
  readonly ref: string | null;
  readonly expires_at: string | null;
}

export interface FileRow {
  readonly ref: string;
  readonly size: number;
  readonly mime: string;
  readonly kind: "image" | "file";
}

function upload(row: SqlRow): UploadRow {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    mime: text(row, "mime"),
    size: int(row, "size"),
    received: int(row, "received"),
    ref: textOrNull(row, "ref"),
    expires_at: isoOrNull(row, "expires_at"),
  };
}

export async function insertUpload(
  db: SqlRunner,
  u: { readonly id: string; readonly name: string; readonly mime: string; readonly size: number; readonly expires_at: Date },
  now: Date,
): Promise<void> {
  await db.query("insert into uploads (id, name, mime, size, received, expires_at, created_at, updated_at) values ($1, $2, $3, $4, 0, $5, $6, $6)", [
    u.id,
    u.name,
    u.mime,
    u.size,
    u.expires_at.toISOString(),
    now.toISOString(),
  ]);
}

export async function getUpload(db: SqlRunner, id: string): Promise<UploadRow | undefined> {
  const row = first((await db.query("select id, name, mime, size, received, ref, expires_at from uploads where id = $1", [id])).rows);
  return row === undefined ? undefined : upload(row);
}

/** How far an unfinished upload has got. */
export async function setReceived(db: SqlRunner, id: string, received: number, now: Date): Promise<void> {
  await db.query("update uploads set received = $2, updated_at = $3 where id = $1 and ref is null", [id, received, now.toISOString()]);
}

/**
 * The last byte is in: the content row, then the upload (lock order: files → uploads). Content already stored keeps
 * what it was found to be; its `updated_at` moves on, so cleanup leaves it alone while this upload places the file.
 */
export async function completeUpload(tx: SqlRunner, id: string, file: FileRow, now: Date): Promise<FileRow> {
  const at = now.toISOString();
  await tx.query("insert into files (ref, size, mime, kind, created_at, updated_at) values ($1, $2, $3, $4, $5, $5) on conflict (ref) do update set updated_at = excluded.updated_at", [
    file.ref,
    file.size,
    file.mime,
    file.kind,
    at,
  ]);
  await tx.query("update uploads set ref = $2, received = $3, updated_at = $4 where id = $1 and ref is null", [id, file.ref, file.size, at]);
  return (await getFile(tx, file.ref)) ?? file;
}

export async function getFile(db: SqlRunner, ref: string): Promise<FileRow | undefined> {
  const row = first((await db.query("select ref, size, mime, kind from files where ref = $1", [ref])).rows);
  if (row === undefined) return undefined;
  return { ref: text(row, "ref"), size: int(row, "size"), mime: text(row, "mime"), kind: text(row, "kind") === "image" ? "image" : "file" };
}

/** The name to download this content under: the latest upload of it. */
export async function downloadName(db: SqlRunner, ref: string): Promise<string | undefined> {
  const row = first((await db.query("select name from uploads where ref = $1 order by created_at desc, id desc limit 1", [ref])).rows);
  return row === undefined ? undefined : text(row, "name");
}

/** Sessions that use this content. */
export async function sessionsUsing(db: SqlRunner, ref: string): Promise<string[]> {
  return (await db.query("select session_id from file_uses where ref = $1 and session_id is not null order by session_id", [ref])).rows.map((r) => text(r, "session_id"));
}

/**
 * Of these refs, the ones an upload finished (and has not expired) or this session already uses: the rest may not be
 * sent. `session` is absent while the session is being made.
 */
export async function usableRefs(db: SqlRunner, q: { readonly session?: string | undefined; readonly refs: readonly string[] }, now: Date): Promise<Set<string>> {
  if (q.refs.length === 0) return new Set();
  const rows = (
    await db.query(
      `select ref from uploads where ref in ${IDS} and (expires_at is null or expires_at > $3::timestamptz)
       union select ref from file_uses where session_id = $2::text and ref in ${IDS}`,
      [idList(q.refs), q.session ?? null, now.toISOString()],
    )
  ).rows;
  return new Set(rows.map((r) => text(r, "ref")));
}

/**
 * These refs are used by `session` (in the lock order: uploads, then file_uses). The uploads of them stop expiring:
 * sent attachments stay with the session.
 */
export async function recordUses(tx: SqlRunner, u: { readonly session: string; readonly refs: readonly string[]; readonly newId: () => string }, now: Date): Promise<void> {
  if (u.refs.length === 0) return;
  const at = now.toISOString();
  await tx.query(`update uploads set expires_at = null, updated_at = $2 where expires_at is not null and ref in ${IDS}`, [idList(u.refs), at]);
  for (const ref of [...new Set(u.refs)].sort()) {
    await tx.query("insert into file_uses (id, ref, session_id, created_at, updated_at) values ($1, $2, $3, $4, $4) on conflict (ref, session_id) where session_id is not null do nothing", [
      u.newId(),
      ref,
      u.session,
      at,
    ]);
  }
}

/** The domain's own use of a file: its logo. One row, so a new logo takes the old one's place. */
const DOMAIN_LOGO_USE = "domain_logo";

export async function domainLogo(db: SqlRunner): Promise<string | undefined> {
  const row = first((await db.query("select ref from file_uses where id = $1", [DOMAIN_LOGO_USE])).rows);
  return row === undefined ? undefined : text(row, "ref");
}

export async function setDomainLogo(tx: SqlRunner, ref: string, now: Date): Promise<void> {
  await tx.query("insert into file_uses (id, ref, created_at, updated_at) values ($1, $2, $3, $3) on conflict (id) do update set ref = excluded.ref, updated_at = excluded.updated_at", [
    DOMAIN_LOGO_USE,
    ref,
    now.toISOString(),
  ]);
}

export async function clearDomainLogo(tx: SqlRunner): Promise<void> {
  await tx.query("delete from file_uses where id = $1", [DOMAIN_LOGO_USE]);
}

/** These refs, and no others, are used by `task`. Lock order: uploads, then file_uses. */
export async function keepForTask(tx: SqlRunner, u: { readonly task: string; readonly refs: readonly string[]; readonly newId: () => string }, now: Date): Promise<void> {
  const at = now.toISOString();
  const used = (await tx.query("select ref from file_uses where task_id = $1", [u.task])).rows.map((row) => text(row, "ref"));
  await tx.query(`update uploads set expires_at = null, updated_at = $2 where expires_at is not null and ref in ${IDS}`, [idList(u.refs), at]);
  const dropped = used.filter((ref) => !u.refs.includes(ref));
  // Nobody else uses it: its upload expires like one that was never sent.
  await tx.query(
    `update uploads set expires_at = $2, updated_at = $3 where expires_at is null and ref in ${IDS}
       and not exists (select 1 from file_uses fu where fu.ref = uploads.ref and fu.task_id is distinct from $4)`,
    [idList(dropped), new Date(now.getTime() + UNSENT_UPLOAD_TTL_MS).toISOString(), at, u.task],
  );
  await tx.query(`delete from file_uses where task_id = $2 and ref in ${IDS}`, [idList(dropped), u.task]);
  for (const ref of [...u.refs].sort()) {
    await tx.query("insert into file_uses (id, ref, task_id, created_at, updated_at) values ($1, $2, $3, $4, $4) on conflict (ref, task_id) where task_id is not null do nothing", [
      u.newId(),
      ref,
      u.task,
      at,
    ]);
  }
}

/** Whether a session on this node uses the content (`GET /node/files/{ref}`). */
export async function usedOnNode(db: SqlRunner, device: string, ref: string): Promise<boolean> {
  const rows = (await db.query("select 1 from file_uses fu join sessions s on s.id = fu.session_id where fu.ref = $1 and s.node_device_id = $2 limit 1", [ref, device])).rows;
  return rows.length > 0;
}

/** Deletes up to `limit` uploads past their expiry; returns them, to drop their partial files and maybe their content. */
export async function deleteExpiredUploads(db: SqlRunner, now: Date, limit: number): Promise<{ readonly id: string; readonly ref: string | null }[]> {
  const rows = (
    await db.query("delete from uploads where id in (select id from uploads where expires_at is not null and expires_at <= $1 order by expires_at, id limit $2) returning id, ref", [
      now.toISOString(),
      limit,
    ])
  ).rows;
  return rows.map((r) => ({ id: text(r, "id"), ref: textOrNull(r, "ref") }));
}

/**
 * Deletes up to `limit` content rows that no upload and no session use and that were last written before `before`;
 * returns their refs, whose files the caller retires. An upload finishing the same content meanwhile moves
 * `updated_at` on, so its row is not deleted under it.
 */
export async function deleteUnusedFiles(db: SqlRunner, before: Date, limit: number): Promise<string[]> {
  const rows = (
    await db.query(
      `delete from files where ref in (
         select f.ref from files f where f.updated_at <= $1
           and not exists (select 1 from uploads u where u.ref = f.ref)
           and not exists (select 1 from file_uses fu where fu.ref = f.ref)
           and not exists (select 1 from domain_profiles p where p.avatar_ref = f.ref) -- a retained avatar (tables.md)
         order by f.ref limit $2 for update of f skip locked)
       and updated_at <= $1
       returning ref`,
      [before.toISOString(), limit],
    )
  ).rows;
  return rows.map((r) => text(r, "ref")).sort();
}
