// Persistent node identity (`~/.cove/node/identity.json`, format 1, mode 0600).
import * as z from "zod";

import { NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import { readJsonFile, removeIfExists, writeJsonAtomic } from "../../shared/json-file.js";

export const NodeIdentitySchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  device_id: z.string().min(1),
  host_id: z.string().min(1),
  credential: z.string().min(1),
  hub: z.object({
    id: z.string().min(1),
    addrs: z.array(z.string().min(1)).min(1),
    fingerprint: z.string().min(1),
    lan_first: z.boolean().optional(),
    fallback: z.string().min(1).optional(),
  }),
});
export type NodeIdentity = z.infer<typeof NodeIdentitySchema>;

export class MissingNodeIdentity extends Error {
  constructor(path: string) {
    super(`node identity not found at ${path}`);
  }
}

export class IdentityStore {
  readonly #path: string;
  #current: NodeIdentity | undefined;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
  }

  get current(): NodeIdentity | undefined {
    return this.#current;
  }

  /** Resolves once all queued disk writes have finished. */
  idle(): Promise<void> {
    return this.#writeChain;
  }

  async load(): Promise<NodeIdentity | undefined> {
    await this.#writeChain;
    const result = await readJsonFile(this.#path, NodeIdentitySchema);
    if (!result.ok) {
      if (result.kind === "missing") {
        this.#current = undefined;
        return undefined;
      }
      throw new Error(result.message);
    }
    this.#current = result.value;
    return result.value;
  }

  save(identity: NodeIdentity): Promise<void> {
    const validated = NodeIdentitySchema.parse(identity);
    this.#current = validated;
    return this.#enqueue(() => writeJsonAtomic(this.#path, validated));
  }

  updateHub(addrs: readonly string[], fingerprint: string, fallback?: string, lanFirst = false): Promise<NodeIdentity> {
    if (!this.#current) return Promise.reject(new Error("cannot update hub info before node identity is loaded"));
    const updated: NodeIdentity = {
      ...this.#current,
      hub: {
        ...this.#current.hub,
        addrs: [...addrs],
        fingerprint,
        fallback,
        lan_first: lanFirst || undefined,
      },
    };
    this.#current = updated;
    return this.#enqueue(() => writeJsonAtomic(this.#path, updated)).then(() => updated);
  }

  rotateCredential(credential: string): Promise<NodeIdentity> {
    if (!this.#current) return Promise.reject(new Error("cannot rotate credential before node identity is loaded"));
    const updated: NodeIdentity = {
      ...this.#current,
      credential,
    };
    this.#current = updated;
    return this.#enqueue(() => writeJsonAtomic(this.#path, updated)).then(() => updated);
  }

  remove(): Promise<void> {
    this.#current = undefined;
    return this.#enqueue(() => removeIfExists(this.#path));
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.#writeChain.then(task);
    this.#writeChain = next.catch(() => undefined);
    return next;
  }
}
