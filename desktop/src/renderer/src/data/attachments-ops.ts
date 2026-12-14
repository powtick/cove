// Pure attachment classification and upload helper (testable without DOM or Electron preload).

import type { InputPart } from "@agent-bridge/protocol";
import type { DownloadedFile, HubBridge, HubResult, UploadedFile } from "../../../shared/bridge";
import { CoveError } from "./link";
import type { SessionCaps } from "./timeline";

export interface UploadableAttachment {
  readonly name: string;
  readonly mime?: string;
  readonly file?: { readonly type?: string; arrayBuffer(): Promise<ArrayBuffer> };
  readonly bytes?: Uint8Array;
  readonly staged?: UploadedFile;
  readonly asFile?: boolean;
  /** An already uploaded part withdrawn from this domain's queue. */
  readonly part?: Extract<InputPart, { type: "image" | "attachment" }>;
  readonly hubId?: string;
}

/**
 * Decides whether an uploaded file goes as an ABP `image` part or an `attachment` part (api.md §1.6):
 * respects the user's “Send as file” override (`asFile`) and the session's `input.attachments@1` limits.
 */
export function classifyAttachmentPart(uploaded: UploadedFile, options: { asFile?: boolean; caps?: SessionCaps } = {}): InputPart {
  if (options.asFile) return { type: "attachment", ref: uploaded.ref, name: uploaded.name, mime: uploaded.mime };
  const caps = options.caps;
  const allowImage =
    uploaded.kind === "image" &&
    (caps ? caps.attachImages : true) &&
    (!caps || caps.imageFormats.length === 0 || caps.imageFormats.includes(uploaded.mime)) &&
    (!caps || caps.imageMaxBytes === undefined || uploaded.size <= caps.imageMaxBytes);
  if (allowImage) return { type: "image", ref: uploaded.ref, mime: uploaded.mime, name: uploaded.name };
  return { type: "attachment", ref: uploaded.ref, name: uploaded.name, mime: uploaded.mime };
}

export type FileUploader = HubBridge["uploadFile"];
export type FileDownloader = (input: { hub_id: string; ref: string }) => Promise<HubResult<DownloadedFile>>;

function withdrawnPart(hubId: string, item: UploadableAttachment): InputPart | undefined {
  if (!item.part || item.hubId !== hubId) return undefined;
  if (item.asFile === false && item.part.type === "attachment" && item.part.mime?.startsWith("image/")) return { ...item.part, type: "image", mime: item.part.mime };
  return item.asFile && item.part.type === "image" ? { ...item.part, type: "attachment", name: item.name } : item.part;
}

/** Uploads picked attachments to `hubId` using `uploader` and returns ABP `InputPart[]`. */
export async function uploadAttachments(hubId: string, items: readonly UploadableAttachment[], uploader: FileUploader, options: { caps?: SessionCaps } = {}): Promise<InputPart[]> {
  if (items.length === 0) return [];
  const parts: InputPart[] = [];
  for (const item of items) {
    const format = { ...(item.asFile === undefined ? {} : { asFile: item.asFile }), ...(options.caps ? { caps: options.caps } : {}) };
    if (item.staged && item.hubId === hubId) {
      parts.push(classifyAttachmentPart(item.staged, format));
      continue;
    }
    const uploaded = withdrawnPart(hubId, item);
    if (uploaded) {
      parts.push(uploaded);
      continue;
    }
    const bytes = item.bytes ?? (item.file ? new Uint8Array(await item.file.arrayBuffer()) : undefined);
    if (!bytes) continue;
    const mime = item.mime || item.file?.type || "application/octet-stream";
    const res = await uploader({ hub_id: hubId, name: item.name, mime, bytes });
    if (!res.ok) throw new CoveError(res.error.name, res.error.data ?? {});
    parts.push(classifyAttachmentPart(res.value, format));
  }
  return parts;
}
