// Keep transfers with the draft across session changes. A removed file or forgotten domain cannot come
// back when a progress event or completion arrives. Toggling the send format preserves the File handle.
import type { FileUploader } from "../data/attachments-ops";
import { attached, type Picked, setAttachments } from "./drafts";

function change(key: string, file: File, transform: (picked: Picked) => Picked) {
  const files = attached.get(key);
  const current = files?.find((p) => p.file === file);
  if (!files || !current) return;
  setAttachments(
    key,
    files.map((p) => (p === current ? transform(p) : p)),
  );
}

async function transfer(key: string, file: File, hubId: string, upload: FileUploader) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!attached.get(key)?.some((p) => p.file === file)) return;
    const result = await upload({ hub_id: hubId, name: file.name, mime: file.type || "application/octet-stream", bytes }, (offset) => change(key, file, (p) => ({ ...p, upload: offset })));
    if (result.ok) {
      const staged = result.value;
      change(key, file, ({ file: _file, upload: _upload, ...rest }) => ({ ...rest, hubId, ref: staged.ref, staged }));
      return;
    }
  } catch {
    // A file read or transport failure, like a refusal, can be retried from the same tile.
  }
  change(key, file, (p) => ({ ...p, upload: "failed" }));
}

/** Read one file at a time from a large selection, without holding a copy of the whole selection. */
export async function stageFiles(key: string, batch: readonly Picked[], hubId: string, upload: FileUploader) {
  for (const picked of batch) {
    const file = picked.file;
    if (file && !picked.tooBig && attached.get(key)?.some((p) => p.file === file)) await transfer(key, file, hubId, upload);
  }
}
