import { live } from "../data/live";
import { useSettings } from "../settings/store";
import { MAX_FILES } from "./drafts";

// How much a box takes in a domain: the hub's own numbers when connected, else the domain settings' and the defaults.

/** The domain's attachment limit, in bytes (domain settings, 500 MB by default). */
export function useAttachLimit(domain: string | undefined): number {
  const settingsMb = useSettings((s) => (domain ? (s.data.domains as Record<string, { attachment_limit: number } | undefined>)[domain]?.attachment_limit : undefined) ?? 500);
  if (live && domain) {
    const exact = live.store.getState().domains[domain]?.data.domain?.settings.connection.value.attachment_max_bytes;
    if (typeof exact === "number" && exact > 0) return exact;
  }
  return settingsMb * 1024 * 1024;
}

/** Max attachments per message from hub hello constants (default 10). */
export function maxAttachmentsFor(domain: string | undefined, capMax?: number): number {
  const fromHello = domain ? live?.store.getState().domains[domain]?.hello?.constants.max_attachments_per_message : undefined;
  const base = typeof fromHello === "number" && fromHello > 0 ? fromHello : MAX_FILES;
  return typeof capMax === "number" && capMax > 0 ? Math.min(base, capMax) : base;
}
