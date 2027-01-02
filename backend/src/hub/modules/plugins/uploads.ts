// Tool inputs stay outside the attachment catalogue and the plugin's persistent data.
// Node batches are consumed once. Only a committed pending approval can keep them across restarts.
import { join } from "node:path";
import type { JsonObject } from "@agent-bridge/protocol";
import { mapPluginFiles, type PluginTool } from "../../../ops/index.js";
import { sha256Hex } from "../../../platform/crypto.js";
import type { SqlDatabase } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { MAX_ATTACHMENTS_PER_MESSAGE, PLUGIN_TOOL_TIMEOUT_MS } from "../../../shared/constants.js";
import type { Logger } from "../../../shared/log.js";
import { approvalFiles, type FileSnapshot } from "../../db/repos/plugin-approvals.js";
import type { Download } from "../../files/access.js";
import { byteRange } from "../../files/range.js";
import { sniff } from "../../files/sniff.js";
import { LocalAttachmentStore } from "../../files/store.js";
import { type UploadDone, validUploadName } from "../../files/uploads.js";
import { type Outcome, ok, refuse } from "../../outcome.js";

type Batch = { device: string; files: FileSnapshot[]; busy: boolean; at: number };
type Ports = { db: SqlDatabase; clock: Clock; newId: () => string; log: Logger };

export class ToolUploads {
  readonly store: LocalAttachmentStore;
  readonly #batches = new Map<string, Batch>();
  constructor(
    root: string,
    private readonly deps: Ports,
    private readonly approvals: boolean,
  ) {
    this.store = new LocalAttachmentStore(join(root, ".calls"));
  }
  async upload(device: string, id: string, name: string, size: number, body: AsyncIterable<Uint8Array>): Promise<Outcome<UploadDone>> {
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(id) || !validUploadName(name) || /[\\/]/.test(name) || name === "." || name === "..") return refuse("invalid_params");
    const batch = this.#batches.get(id) ?? { device, files: [], busy: false, at: 0 };
    if (batch.device !== device || batch.busy || batch.files.length >= MAX_ATTACHMENTS_PER_MESSAGE) return refuse("invalid_params");
    batch.busy = true;
    this.#batches.set(id, batch);
    const ref = sha256Hex(this.deps.newId());
    try {
      const wrote = await this.store.append(ref, 0, body, size);
      if (wrote.over || wrote.broken || wrote.offset !== size) return refuse("invalid_params");
      const data = await this.store.digest(ref);
      const { mime, kind } = sniff(data.head, "");
      batch.files.push({ name, size, ref, type: mime, digest: data.ref });
      return ok({ name, size, ref, kind, mime });
    } finally {
      batch.busy = false;
      batch.at = this.deps.clock.now().getTime();
      if (!batch.files.some((f) => f.ref === ref)) await this.store.discard(ref);
    }
  }

  fingerprint(id: string) {
    return this.#batches.get(id)?.files.map(({ digest, name }) => ({ digest, name })) ?? id;
  }
  take(device: string | undefined, id: string) {
    const batch = this.#batches.get(id);
    if (!batch || batch.device !== device || batch.busy) return;
    this.#batches.delete(id);
    return batch.files;
  }
  async cancel(device: string | undefined, id: string) {
    const files = this.take(device, id);
    if (files) await this.remove(files);
  }
  async remove(files: readonly FileSnapshot[]) {
    for (const { ref } of files) await this.store.discard(ref).catch(() => this.deps.log.error("plugin_file_cleanup_failed", {}));
  }

  async recover() {
    const live = await approvalFiles(this.deps.db, this.deps.clock.now());
    const keep = new Set(live.map((f) => f.ref));
    for (const ref of await this.store.partials()) if (!keep.has(ref)) await this.store.discard(ref);
  }
  async prune() {
    for (const [id, batch] of this.#batches) {
      if (!batch.busy && this.deps.clock.now().getTime() - batch.at > PLUGIN_TOOL_TIMEOUT_MS) await this.cancel(batch.device, id);
    }
  }
  file(file: FileSnapshot) {
    return { name: file.name, size: file.size, type: file.type, path: this.store.partialPath(file.ref) };
  }
  async verify(files: readonly FileSnapshot[]) {
    for (const file of files) {
      const digest = await this.store.digest(file.ref).catch(() => undefined);
      if (!digest || digest.ref !== file.digest || digest.size !== file.size) throw new Error("File unavailable or changed: " + file.name + ". Attach it again.");
    }
  }
  arguments(tool: PluginTool, args: JsonObject, files: readonly FileSnapshot[]) {
    let seen = 0;
    const mapped = mapPluginFiles(tool.input_schema, args, (slot, index) => {
      const file = files[index];
      if (!file || slot !== String(index)) throw new Error("The file was not uploaded. Cove may have been upgraded while this session was open. Retry with cove plugin call or reopen the session.");
      seen++;
      return this.file(file);
    });
    if (seen !== files.length) throw new Error("The files do not match the tool. Check its current arguments.");
    return mapped;
  }

  /** Same authenticated clients and lifetime as plugin/approval. Never look in the regular file store. */
  async download(ref: string, range: string | null): Promise<Outcome<Download>> {
    if (!this.approvals || !/^tool-[0-9a-f]{64}$/.test(ref)) return refuse("forbidden");
    const pending = await approvalFiles(this.deps.db, this.deps.clock.now(), ref.slice("tool-".length));
    const file = pending.find((f) => "tool-" + f.ref === ref);
    if (!file) return refuse("forbidden");
    try {
      await this.verify([file]);
    } catch {
      return refuse("not_found");
    }
    return ok({ path: this.store.partialPath(file.ref), size: file.size, name: file.name, mime: file.type, range: byteRange(range, file.size) });
  }
}
