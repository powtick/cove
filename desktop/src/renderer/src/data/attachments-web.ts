// Renderer-only attachment IPC, preview URL cache, and browser file download (uses Electron bridge and DOM).

import type { InputPart } from "@agent-bridge/protocol";
import { bridge } from "../platform/electron";
import { type FileDownloader, type UploadableAttachment, uploadAttachments } from "./attachments-ops";
import { CoveError } from "./link";
import type { SessionCaps } from "./timeline";

/** Uploads picked attachments to `hubId` via main-process IPC and returns ABP `InputPart[]`. */
export function uploadAttachmentsOnHub(hubId: string, items: readonly UploadableAttachment[], options: { caps?: SessionCaps } = {}): Promise<InputPart[]> {
  const uploader = bridge()?.hub.uploadFile;
  if (!uploader) return Promise.reject(new CoveError("not_connected"));
  return uploadAttachments(hubId, items, uploader, options);
}

const previewUrls = new Map<string, string>();
const inflightPreviews = new Map<string, Promise<string | null>>();

function cacheKey(hubId: string, ref: string): string {
  return `${hubId}\0${ref}`;
}

/** Downloads an image attachment once via main process and caches an object URL for preview rendering. */
export function loadAttachmentPreview(hubId: string, ref: string, downloader?: FileDownloader): Promise<string | null> {
  const key = cacheKey(hubId, ref);
  const cached = previewUrls.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = inflightPreviews.get(key);
  if (pending !== undefined) return pending;
  const download = downloader ?? bridge()?.hub.downloadFile;
  if (!download) return Promise.resolve(null);
  const task = download({ hub_id: hubId, ref })
    .then((res) => {
      if (!res.ok) return null;
      const copy = new Uint8Array(res.value.bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: res.value.mime }));
      previewUrls.set(key, url);
      return url;
    })
    .catch(() => null)
    .finally(() => {
      inflightPreviews.delete(key);
    });
  inflightPreviews.set(key, task);
  return task;
}

/** Opens a downloaded file in Quick Look. Other platforms get a download. */
export async function previewFile(hubId: string, ref: string, name: string, source?: "workspace"): Promise<boolean> {
  const b = bridge();
  if (b?.os === "darwin") {
    const result = await b.hub.previewFile({ hub_id: hubId, ref, source, name: name || ref });
    return result.ok && result.value;
  }
  const download = b?.hub.downloadFile;
  if (!download) return false;
  const res = await download({ hub_id: hubId, ref, source });
  if (!res.ok) return false;
  const copy = new Uint8Array(res.value.bytes);
  const url = URL.createObjectURL(new Blob([copy], { type: res.value.mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name || ref;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}

/** Releases cached attachment object URLs belonging to a dropped domain. */
export function clearDomainAttachments(hubId: string): void {
  const prefix = `${hubId}\0`;
  for (const [key, url] of [...previewUrls]) {
    if (!key.startsWith(prefix)) continue;
    URL.revokeObjectURL(url);
    previewUrls.delete(key);
  }
}
