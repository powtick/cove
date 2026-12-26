// The domains' logos (modules §4): each picture is downloaded once and kept on this computer, so it also shows while
// its hub is out of reach. `Domain.logo` says which picture is the current one.

import { useEffect } from "react";
import * as z from "zod";
import { create, useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { bridge } from "../platform/electron";
import type { Snapshot } from "../shared";
import { live } from "./live";

const STORE_KEY = "cove.desktop.domain-logos";

/** By hub: the picture's ref, and the picture itself as a `data:` address. */
const LogosSchema = z.record(z.string(), z.object({ ref: z.string(), url: z.string().startsWith("data:image/") }));
type Logos = Readonly<z.infer<typeof LogosSchema>>;
type Kept = Logos[string];

function read(): Logos {
  try {
    return LogosSchema.parse(JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}"));
  } catch {
    return {};
  }
}

const useLogos = create<{ kept: Logos }>()(() => ({ kept: live ? read() : {} }));

/** Another window may have kept other domains' logos meanwhile, so what is stored is read again first. */
function store(hubId: string, logo: Kept | null): void {
  const { [hubId]: _old, ...others } = { ...useLogos.getState().kept, ...read() };
  const kept = logo ? { ...others, [hubId]: logo } : others;
  useLogos.setState({ kept });
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(kept));
  } catch {
    // A full storage keeps the logo for this run only.
  }
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const loading = new Set<string>();

async function load(hubId: string, ref: string): Promise<void> {
  const key = `${hubId}\0${ref}`;
  const download = bridge()?.hub.downloadFile;
  if (!download || loading.has(key)) return;
  loading.add(key);
  try {
    const file = await download({ hub_id: hubId, ref });
    if (file.ok && file.value.mime.startsWith("image/")) store(hubId, { ref, url: await dataUrl(new Blob([new Uint8Array(file.value.bytes)], { type: file.value.mime })) });
  } finally {
    loading.delete(key);
  }
}

/** A domain's logo as an image address; undefined while it has none or its first picture is not here yet. */
export function useDomainLogo({ id, logo, hub }: Snapshot["domains"][number]): string | undefined {
  const kept = useLogos((s) => s.kept[id]);
  const reachable = hub === undefined;
  useEffect(() => {
    if (live && logo && kept?.ref !== logo && reachable) runDetached("domain.logo", load(id, logo));
  }, [id, logo, kept?.ref, reachable]);
  if (!live) return logo;
  return logo && kept?.url;
}

/** Whether a domain's hub takes a logo: one from before says nothing about how large it may be. */
export const useTakesLogo: (hubId: string) => boolean = live ? takesLogo(live) : () => true;

function takesLogo(runtime: NonNullable<typeof live>) {
  return (hubId: string) => useZustand(runtime.store, (hub) => hub.domains[hubId]?.hello?.constants.domain_logo_max_bytes !== undefined);
}

/** Forgets a dropped domain's logo. */
export function dropDomainLogo(hubId: string): void {
  if (useLogos.getState().kept[hubId]) store(hubId, null);
}
