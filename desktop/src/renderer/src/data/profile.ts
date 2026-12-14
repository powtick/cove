// One profile per domain. A domain change carries no profile fields, so read them after subscribing
// and again on each change. Writes only replace their own field; name and photo can be edited together.
import { OPS } from "@cove/backend/ops";
import * as z from "zod";
import type { HubBridge } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import { call, type Requester } from "./cove";
import { CoveError } from "./link";

export const AccountSchema = OPS["profile/get"].result.extend({ photo: z.instanceof(Blob).optional() });
export type Account = z.infer<typeof AccountSchema>;

/** A reply can predate a concurrent edit of the other field. */
function merged(current: Account, field: "name" | "avatar", profile: Account["profile"], photo: Blob | null): Account {
  if (field === "name") return { ...current, profile: { ...current.profile, name: profile.name } };
  return { avatar_max_bytes: current.avatar_max_bytes, profile: { ...profile, name: current.profile.name }, ...(photo && { photo }) };
}

interface ProfileHost {
  hub: string;
  link: Requester & { readonly ready: boolean };
  files: Pick<HubBridge, "downloadFile" | "uploadFile">;
  current(): Account | undefined;
  show(account: Account): void;
  failed(reason: string): void;
}

export class DomainProfile {
  readonly #host: ProfileHost;
  #generation = 0;
  #reading: object | undefined;
  #saving = new Set<"name" | "avatar">();
  #changed = false;

  constructor(host: ProfileHost) {
    this.#host = host;
  }

  down() {
    this.#generation++;
    this.#reading = undefined;
    this.#saving.clear();
    this.#changed = false;
  }

  refresh() {
    if (!this.#host.link.ready) return;
    if (this.#saving.size) {
      this.#changed = true;
      return;
    }
    this.#reading = {};
    runDetached("profile.get", this.#load(this.#reading));
  }

  async #load(read: object) {
    const host = this.#host;
    try {
      const result = await call(host.link, "profile/get", {});
      if (read !== this.#reading) return;
      const ref = result.profile.avatar;
      const current = host.current();
      if (ref && current?.profile.avatar === ref && current.photo) {
        host.show({ ...result, photo: current.photo });
        return;
      }
      host.show(result);
      if (!ref) return;
      const file = await host.files.downloadFile({ hub_id: host.hub, ref });
      if (read !== this.#reading) return;
      if (!file.ok) throw new CoveError(file.error.name);
      const photo = new Blob([new Uint8Array(file.value.bytes)], { type: file.value.mime });
      host.show({ ...result, photo });
    } catch (error) {
      if (read === this.#reading && host.link.ready) host.failed(error instanceof CoveError ? error.name : "internal");
    } finally {
      if (read === this.#reading) this.#reading = undefined;
    }
  }

  async save(change: { name: string } | { photo: Blob | null }) {
    const host = this.#host;
    const initial = host.current();
    if (!initial || !host.link.ready) throw new CoveError("not_connected");
    const field = "name" in change ? "name" : "avatar";
    if (this.#saving.has(field)) return;
    const name = "name" in change ? change.name.trim() : undefined;
    if (name !== undefined && (!name || name === initial.profile.name)) return;
    const generation = this.#generation;
    this.#saving.add(field);
    if (this.#reading) {
      this.#changed = true;
      this.#reading = undefined;
    }
    try {
      const photo = "photo" in change ? change.photo : null;
      const avatar = photo ? await this.#upload(photo, initial.avatar_max_bytes, generation) : undefined;
      if (generation !== this.#generation) return;
      const result = await call(host.link, "profile/update", name !== undefined ? { field: "name", name } : { field: "avatar", ...(avatar && { avatar }) });
      const current = host.current();
      if (!current || generation !== this.#generation) return;
      host.show(merged(current, field, result.profile, photo));
    } finally {
      if (generation === this.#generation) this.#finish(field);
    }
  }

  #finish(field: "name" | "avatar") {
    this.#saving.delete(field);
    if (!this.#saving.size && this.#changed) {
      this.#changed = false;
      this.refresh();
    }
  }

  async #upload(photo: Blob, limit: number, generation: number) {
    if (photo.size > limit) throw new CoveError("attachment_too_large");
    const bytes = new Uint8Array(await photo.arrayBuffer());
    if (generation !== this.#generation) throw new CoveError("connection_lost");
    const res = await this.#host.files.uploadFile({ hub_id: this.#host.hub, name: "avatar.jpg", mime: photo.type, bytes });
    if (!res.ok) throw new CoveError(res.error.name);
    return res.value.ref;
  }
}
