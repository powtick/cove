// The domains this app has joined and the credential for each (docs/architecture/boundary.md, the main
// process's row). The list is JSON in userData; a credential is sealed through safeStorage (the OS keychain)
// before it is written and opened only when a request needs it. What leaves this module for the renderer is
// DomainInfo, which has no credential in it.

import { isLoopbackEndpoint } from "@cove/backend/ops";
import * as z from "zod";
import type { DomainInfo } from "../shared/bridge";
import { reportDetached } from "../shared/detached";
import type { HubTarget } from "./http";
import type { Routes } from "./routes";

/** Seals and opens credentials: safeStorage in the app, a stand-in in tests. */
export interface Vault {
  /** False where the OS offers no keychain; credentials then last until the app quits. */
  available(): boolean | Promise<boolean>;
  seal(plain: string): string | Promise<string>;
  /** Throws when `sealed` cannot be opened (another machine, a reset keychain). */
  open(sealed: string): string | Promise<string>;
}

/** Where the list is kept: userData/domains.json in the app. */
export interface ListFile {
  /** The text, or null when there is no file yet. */
  read(): string | null;
  write(text: string): void;
}

const StoredSchema = z.object({
  hub_id: z.string().min(1),
  name: z.string(),
  relay_addr: z.string().optional(),
  addrs: z.array(z.string()).min(1),
  fingerprint: z.string(),
  last_addr: z.string().optional(),
  /** The credential, sealed by the vault. */
  sealed: z.string().optional(),
  /** Sent when pairing again, so the hub keeps this client's row and device. */
  client_id: z.string().optional(),
});
type Stored = z.infer<typeof StoredSchema>;

const FileSchema = z.object({ version: z.literal(1), domains: z.array(StoredSchema) });

function parseList(text: string | null): Stored[] {
  if (text === null) return [];
  try {
    const parsed = FileSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.domains : [];
  } catch {
    return [];
  }
}

export class DomainStore {
  readonly #file: ListFile;
  readonly #vault: Vault;
  #domains: Stored[];
  /** Decrypted credentials only live in the main process; a missing vault uses the same memory store. */
  readonly #credentials = new Map<string, string>();
  /** Domains whose saved credential this run could not open: kept, but they need pairing again. */
  readonly #unreadable = new Set<string>();
  readonly ready: Promise<void>;

  constructor(file: ListFile, vault: Vault) {
    this.#file = file;
    this.#vault = vault;
    this.#domains = parseList(file.read());
    this.ready = this.#restore();
  }

  async #restore(): Promise<void> {
    for (const d of this.#domains) {
      if (d.sealed === undefined) continue;
      try {
        const plain = await this.#vault.open(d.sealed);
        if (this.#find(d.hub_id)?.sealed === d.sealed) this.#credentials.set(d.hub_id, plain);
      } catch {
        // A reset or different keychain requires pairing again.
        this.#unreadable.add(d.hub_id);
      }
    }
  }

  list(): DomainInfo[] {
    return this.#domains.map((d) => this.#info(d));
  }

  get(hubId: string): DomainInfo | undefined {
    const d = this.#find(hubId);
    return d && this.#info(d);
  }

  /** The credential, for a request the main process is about to make. Never handed to the renderer. */
  credential(hubId: string): string | undefined {
    return this.#credentials.get(hubId);
  }

  clientId(hubId: string): string | undefined {
    return this.#find(hubId)?.client_id;
  }

  /**
   * Adds a domain, or updates its name and addresses. A credential belongs to the key it was issued
   * behind: if the fingerprint changes, the credential is dropped and the client pairs again.
   */
  add(entry: { hub_id: string; name: string; addrs: readonly string[]; relay_addr?: string | undefined; fingerprint: string }): DomainInfo {
    const old = this.#find(entry.hub_id);
    const next: Stored = { hub_id: entry.hub_id, name: entry.name, addrs: [...entry.addrs], fingerprint: entry.fingerprint };
    if (entry.relay_addr) next.relay_addr = entry.relay_addr;
    if (old?.client_id !== undefined) next.client_id = old.client_id;
    if (old && old.fingerprint === entry.fingerprint) {
      if (old.last_addr && entry.addrs.includes(old.last_addr)) next.last_addr = old.last_addr;
      if (old.sealed !== undefined) next.sealed = old.sealed;
    } else {
      this.#credentials.delete(entry.hub_id);
      this.#unreadable.delete(entry.hub_id);
    }
    this.#domains = old ? this.#domains.map((d) => (d === old ? next : d)) : [...this.#domains, next];
    this.#save();
    return this.#info(next);
  }

  /** New addresses from the hub (`domain` topic). The fingerprint stays: only the hub's key can change that. */
  setAddrs(hubId: string, addrs: readonly string[], relayAddr?: string): void {
    if (!addrs.length || (addrs.every(isLoopbackEndpoint) && this.#find(hubId)?.addrs.some((a) => !isLoopbackEndpoint(a)))) return;
    this.#update(hubId, (d) => ({ ...d, relay_addr: relayAddr || undefined, addrs: [...addrs], last_addr: d.last_addr && addrs.includes(d.last_addr) ? d.last_addr : undefined }));
  }

  /** A connect link may name a new key for an existing id. Only reuse a preference for the same identity. */
  routes({ hub_id, addrs, relay_addr, fingerprint }: Pick<DomainInfo, "hub_id" | "addrs" | "relay_addr" | "fingerprint">): Routes {
    const d = this.#find(hub_id);
    return { hub_id, addrs, ...(relay_addr && { relay_addr }), fingerprint, preferred: d?.fingerprint === fingerprint ? d.last_addr : undefined };
  }

  /** A late result for a previous key or an address the hub withdrew must never bring it back. */
  remember(hubId: string, { addr, fingerprint }: HubTarget): void {
    const d = this.#find(hubId);
    if (d?.fingerprint !== fingerprint || !d.addrs.includes(addr) || d.last_addr === addr) return;
    try {
      this.#update(hubId, (entry) => ({ ...entry, last_addr: addr }));
    } catch (error) {
      // A failed preference write cannot turn a successful upload or connection into a failed one.
      reportDetached("domain.last_addr", error);
    }
  }

  /** Keeps the credential a pairing issued and the client row it belongs to. */
  async saveCredential(hubId: string, credential: string, who: { client_id: string }): Promise<void> {
    const fingerprint = this.#find(hubId)?.fingerprint;
    let sealed: string | undefined;
    try {
      if (await this.#vault.available()) sealed = await this.#vault.seal(credential);
    } catch {
      // If the keychain is unavailable the credential lasts only for this run.
    }
    if (fingerprint === undefined || this.#find(hubId)?.fingerprint !== fingerprint) return;
    this.#credentials.set(hubId, credential);
    this.#unreadable.delete(hubId);
    this.#update(hubId, (d) => {
      const { sealed: _old, ...rest } = d;
      return { ...rest, client_id: who.client_id, ...(sealed === undefined ? {} : { sealed }) };
    });
  }

  remove(hubId: string): void {
    this.#credentials.delete(hubId);
    this.#unreadable.delete(hubId);
    if (!this.#find(hubId)) return;
    this.#domains = this.#domains.filter((d) => d.hub_id !== hubId);
    this.#save();
  }

  #find(hubId: string): Stored | undefined {
    return this.#domains.find((d) => d.hub_id === hubId);
  }

  #update(hubId: string, change: (d: Stored) => Stored): void {
    if (!this.#find(hubId)) return;
    this.#domains = this.#domains.map((d) => (d.hub_id === hubId ? change(d) : d));
    this.#save();
  }

  /** What the renderer gets: the domain as kept, and whether its credential is at hand or could not be opened. */
  #info(d: Stored): DomainInfo {
    return {
      hub_id: d.hub_id,
      name: d.name,
      addrs: [...d.addrs],
      ...(d.relay_addr && { relay_addr: d.relay_addr }),
      fingerprint: d.fingerprint,
      signed_in: this.#credentials.has(d.hub_id),
      credential_unreadable: this.#unreadable.has(d.hub_id),
    };
  }

  #save(): void {
    this.#file.write(`${JSON.stringify({ version: 1, domains: this.#domains }, null, 2)}\n`);
  }
}
