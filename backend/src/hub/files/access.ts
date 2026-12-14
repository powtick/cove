// Who may read an attachment and which ones a message may carry (docs/architecture/api.md §5.1, §5.2, §3.1
// `session/prompt`; tables.md `file_uses`). A client with a credential reads any content the hub stores; a node reads
// what a session on it uses or what the first input of a launch in flight to it carries. A message carries at most
// `MAX_ATTACHMENTS_PER_MESSAGE`, each a finished upload or one this session already uses; sending records the use
// (`recordUses` in the sending transaction), which keeps the content as long as the session.
import type { InputPart } from "@agent-bridge/protocol";

import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "../../shared/constants.js";
import { downloadName, getFile, usableRefs, usedOnNode } from "../db/repos/files.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { type ByteRange, byteRange } from "./range.js";
import type { AttachmentStore } from "./store.js";

export interface AttachmentAccessDeps {
  readonly db: SqlDatabase;
  readonly store: AttachmentStore;
  /** Whether a launch in flight to this node carries the ref in its first input (the launch registry knows). */
  readonly launching: (device: string, ref: string) => boolean;
}

/** What the HTTP layer streams: `200` with the whole file, `206` with a part, `416` for a range past the end. */
export interface Download {
  readonly path: string;
  readonly size: number;
  readonly mime: string;
  readonly name?: string | undefined;
  readonly range: ByteRange;
}

const REF = /^[0-9a-f]{64}$/;

/** `GET /files/{ref}`. A ref nobody stored reads like one that is gone: `forbidden`. */
export async function clientDownload(deps: AttachmentAccessDeps, req: { readonly ref: string; readonly range?: string | null }): Promise<Outcome<Download>> {
  if (!REF.test(req.ref)) return refuse("forbidden");
  const file = await getFile(deps.db, req.ref);
  if (file === undefined) return refuse("forbidden");
  return ok({
    path: deps.store.pathOf(file.ref),
    size: file.size,
    mime: file.mime,
    name: await downloadName(deps.db, file.ref),
    range: byteRange(req.range, file.size),
  });
}

/** `GET /node/files/{ref}`. */
export async function nodeDownload(deps: AttachmentAccessDeps, device: string, req: { readonly ref: string; readonly range?: string | null }): Promise<Outcome<Download>> {
  if (!REF.test(req.ref)) return refuse("forbidden");
  const file = await getFile(deps.db, req.ref);
  if (file === undefined) return refuse("forbidden");
  if (!deps.launching(device, req.ref) && !(await usedOnNode(deps.db, device, req.ref))) return refuse("forbidden");
  return ok({ path: deps.store.pathOf(file.ref), size: file.size, mime: file.mime, range: byteRange(req.range, file.size) });
}

/** The refs of an input's `image` and `attachment` parts, each once, in order. */
export function attachmentRefs(parts: readonly InputPart[]): string[] {
  const refs = parts.flatMap((p) => (p.type === "image" || p.type === "attachment" ? [p.ref] : []));
  return [...new Set(refs)];
}

/**
 * Checks an input's attachments before it goes to the node: too many is `invalid_params`, one the sender may not send
 * (not theirs, expired, never finished) is `attachment_unavailable`. `session` is absent while the session is made.
 */
export async function checkAttachments(db: SqlRunner, q: { readonly session?: string | undefined; readonly parts: readonly InputPart[] }, now: Date): Promise<Outcome<string[]>> {
  const refs = attachmentRefs(q.parts);
  if (refs.length > MAX_ATTACHMENTS_PER_MESSAGE) return refuse("invalid_params");
  if (refs.length === 0) return ok([]);
  const usable = await usableRefs(db, { session: q.session, refs }, now);
  if (refs.some((r) => !usable.has(r))) return refuse("attachment_unavailable");
  return ok(refs);
}
