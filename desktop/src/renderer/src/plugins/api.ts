// What the plugin pages read and ask: every domain's hub in the App, the sample in a browser tab. A failed request
// rejects with a `CoveError`; `text.ts` puts it in words.
import type { OpName, OpParams, OpResult, Plugin } from "@cove/backend/ops";
import sampleMail from "@design/fixtures/plugin-mail.png";
import sampleMemory from "@design/fixtures/plugin-memory.png";
import { useEffect, useMemo } from "react";
import { useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { call, unwatch, watch } from "../data/cove";
import { NO_HUB } from "../data/hub";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { useDomainsOn, useModuleDomains } from "../nav/modules";
import { bridge } from "../platform/electron";
import { useStore } from "../store";
import { readPicture, usePictures } from "./pictures";
import { sampleAsk, sampleFolder, usePluginSample } from "./sample";

export type PluginOp = Extract<OpName, `plugin/${string}`>;
export type Ask = <N extends PluginOp>(domain: string, op: N, params: OpParams<N>) => Promise<OpResult<N>>;

const hubAsk: Ask = (domain, op, params) => {
  const link = live?.link(domain);
  return link?.ready ? call(link, op, params) : Promise.reject(new CoveError("not_connected"));
};

export const ask: Ask = live ? hubAsk : sampleAsk;

export const newRequestId = () => crypto.randomUUID();

/** Packs a folder of this computer and uploads it: the package to install from, and the folder. Null: nothing was picked. */
export async function uploadFolder(domain: string, again?: string): Promise<{ readonly ref: string; readonly folder: string } | null> {
  const upload = bridge()?.hub.uploadPluginFolder;
  if (!live || !upload) return sampleFolder();
  const done = await upload({ hub_id: domain, ...(again !== undefined && { folder: again }) });
  if (!done.ok) throw new CoveError(done.error.name, done.error.data ?? {});
  return done.value;
}

const NONE: Readonly<Record<string, Plugin>> = {};

/** A domain's plugins in the order they were installed. */
export function usePlugins(domain: string): readonly Plugin[] {
  const hub = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.data.plugins ?? NONE);
  const sample = usePluginSample((s) => s.plugins[domain] ?? NONE);
  return useMemo(() => inOrder(live ? hub : sample), [hub, sample]);
}

const inOrder = (plugins: Readonly<Record<string, Plugin>>) => Object.values(plugins).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

/** One of them needs a person: signing in again, or a look at why it does not start. */
const needsHelp = (p: Pick<Plugin, "state">) => p.state === "login_expired" || p.state === "failed";
export const needsAttention = (plugin: Plugin) => (plugin.accounts?.length ? plugin.accounts.some(needsHelp) : needsHelp(plugin));
export type Account = NonNullable<Plugin["accounts"]>[number];
export function forAccount(plugin: Plugin, a: Account): Plugin {
  return { ...plugin, account: { id: a.id, name: a.name }, state: a.state, login: a.login, version: a.version, problem: a.problem, last_event_at: undefined };
}
export const ownerOf = (plugin: Plugin) => (plugin.accounts ? plugin.account?.id : undefined);

/** The domains the plugin pages show: those listed whose hub has the module on. */
export const usePluginDomains = () => useDomainsOn("plugins");

/** Whether a plugin of a domain in reach needs attention: the rail's red dot, whatever the domain filter shows. */
export function usePluginsNeedAttention(): boolean {
  const on = useModuleDomains("plugins");
  const domains = useStore((s) => s.snap.domains).filter((domain) => !on || on.includes(domain.id));
  const hub = useZustand(live?.store ?? NO_HUB, (s) => s.domains);
  const sample = usePluginSample((s) => s.plugins);
  return domains.some((domain) => !domain.hub && Object.values((live ? hub[domain.id]?.data.plugins : sample[domain.id]) ?? NONE).some(needsAttention));
}

/** Whether requests to a domain's hub can go. */
export function useReady(domain: string): boolean {
  const ready = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.ready === true);
  return !live || ready;
}

/** Whether the list of a domain's plugins is the hub's own right now: only then is a plugin that is not in it gone. */
export function useListed(domain: string): boolean {
  const phase = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.synced.plugins);
  return !live || phase === "live";
}

/** A plugin's picture as a data address, there at once when it was read before; null when there is none or its hub is out of reach, undefined while that is not known. */
export function useIcon(domain: string, icon: string | undefined): string | null | undefined {
  const ready = useReady(domain);
  const out = useStore((s) => s.snap.domains.some((one) => one.id === domain && one.hub !== undefined));
  const picture = usePictures((s) => (icon === undefined ? null : s[icon]));
  useEffect(() => {
    if (icon !== undefined && live && ready)
      runDetached(
        "plugins.icon",
        readPicture(icon, () => ask(domain, "plugin/icon", { icon })),
      );
  }, [domain, icon, ready]);
  if (live) return picture ?? (out ? null : picture);
  return icon === "memory" ? sampleMemory : icon === "mail" ? sampleMail : null;
}

/** Calls `changed` when a plugin received something, while its events are on screen. */
export function useEventsChanged(domain: string, plugin: string, changed: () => void): void {
  const ready = useReady(domain);
  useEffect(() => {
    const link = live?.link(domain);
    if (!ready || !live || !link) return live ? undefined : usePluginSample.subscribe(changed);
    const off = live.onPluginEvents((hub, key) => {
      if (hub === domain && key === plugin) changed();
    });
    const topics = [{ topic: "plugin_events" as const, key: plugin }];
    runDetached("plugins.watch", watch(link, topics));
    return () => {
      off();
      // The link may be gone by now: then so is the subscription.
      if (link.ready) unwatch(link, topics).catch(() => undefined);
    };
  }, [domain, plugin, ready, changed]);
}
