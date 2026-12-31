// Where the plugin pages are: the page on screen, the dialog over it, the libraries of each domain, what is under way.
import type { OpResult, Plugin, PluginLibrary, PluginOffer, PluginSource } from "@cove/backend/ops";
import { create } from "zustand";
import { CoveError } from "../data/link";
import { scopeOf } from "../shared";
import { useStore } from "../store";
import { type Additions, additions } from "./additions";
import { ask, newRequestId, uploadFolder } from "./api";
import type { Shown } from "./Pager";

/** A plugin that can be installed: where from, and the folder on this computer it was read from. */
export interface Offered {
  readonly domain: string;
  readonly offer: PluginOffer;
  readonly source: PluginSource;
  readonly library?: PluginLibrary;
  readonly folder?: string;
}

export type OpenPage = { readonly kind: "plugin"; readonly domain: string; readonly id: string } | ({ readonly kind: "offer" } & Offered);

export type PluginDialog =
  | { readonly kind: "repository"; readonly domain: string }
  | { readonly kind: "choose"; readonly domain: string; readonly offers: readonly Offered[] }
  /** `account`: only another account next to the ones installed, not an update of one. */
  | { readonly kind: "install"; readonly offered: Offered; readonly account?: true }
  /** A version that asks for more than the one installed. */
  | { readonly kind: "update"; readonly domain: string; readonly id: string; readonly version: string; readonly added: Additions; readonly offered: Offered }
  | { readonly kind: "login" | "settings" | "logs"; readonly domain: string; readonly id: string };

/** What did not work, and on which row it is told. */
export interface Failure {
  readonly at: string;
  readonly error: unknown;
}

/** Where the list of plugins was left: how far it was scrolled, and the row whose page was opened from it. */
interface Left {
  readonly top: number;
  readonly row?: string;
}

/** Where a plugin's page was left for another module, and what it had on screen. */
interface Place {
  readonly top: number;
  readonly detail?: OpResult<"plugin/get">;
  /** The kind of events that is open, and its page. */
  readonly type?: string | undefined;
  readonly events?: Shown<OpResult<"plugin/events">> | undefined;
}

interface PluginsState {
  readonly page: OpenPage | null;
  readonly left: Left;
  readonly place: Place;
  readonly dialog: PluginDialog | null;
  readonly libraries: Readonly<Record<string, readonly PluginLibrary[]>>;
  /** Rows with something under way. */
  readonly busy: Readonly<Record<string, true>>;
  readonly failure: Failure | null;
  show(page: OpenPage | null): void;
  ask(dialog: PluginDialog | null): void;
  setLibraries(domain: string, libraries: readonly PluginLibrary[]): void;
}

/** The row of the list a page is opened from. */
export const rowOf = (page: OpenPage): string => (page.kind === "plugin" ? `plugin:${page.id}` : `offer:${page.library?.id}:${page.offer.path}`);

export const usePluginPages = create<PluginsState>()((set) => ({
  page: null,
  left: { top: 0 },
  place: { top: 0 },
  dialog: null,
  libraries: {},
  busy: {},
  failure: null,
  show: (page) => {
    if (page) useStore.getState().setDomain(page.domain);
    set((s) => ({ page, place: { top: 0 }, dialog: null, failure: null, left: !page && s.page ? { ...s.left, row: rowOf(s.page) } : s.left }));
  },
  ask: (dialog) => set({ dialog, failure: null }),
  setLibraries: (domain, libraries) => set((s) => ({ libraries: { ...s.libraries, [domain]: libraries } })),
}));

export const leaveAt = (place: Partial<Place>) => usePluginPages.setState((s) => ({ place: { ...s.place, ...place } }));

// The domain filter hides the plugin on screen: its page gives way to the list, as an automation's does.
useStore.subscribe((s, before) => {
  const scope = s.scope === before.scope ? null : scopeOf(s.snap.domains, s.scope);
  const { page, show } = usePluginPages.getState();
  if (scope !== null && page !== null && page.domain !== scope) show(null);
});

/** Does something for one row: at most one thing at a time there, and what went wrong is told there. True when it went well. */
export async function attempt(at: string, work: () => Promise<unknown>): Promise<boolean> {
  const { busy } = usePluginPages.getState();
  if (busy[at]) return false;
  usePluginPages.setState((s) => ({ busy: { ...s.busy, [at]: true }, failure: null }));
  try {
    await work();
    return true;
  } catch (error) {
    usePluginPages.setState({ failure: { at, error } });
    return false;
  } finally {
    usePluginPages.setState((s) => {
      const { [at]: _, ...left } = s.busy;
      return { busy: left };
    });
  }
}

export async function loadLibraries(domain: string): Promise<void> {
  const libraries: PluginLibrary[] = [];
  let after: string | undefined;
  do {
    const page = await ask(domain, "plugin/library_list", after === undefined ? {} : { after });
    libraries.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  usePluginPages.getState().setLibraries(domain, libraries);
}

export const offeredBy = (domain: string, library: PluginLibrary, offer: PluginOffer): Offered => ({
  domain,
  offer,
  library,
  source: { from: "library", library: library.id, path: offer.path },
});

/** Adds a repository. One plugin opens its page; a library is one more section of the home page. */
export async function addRepository(domain: string, url: string): Promise<void> {
  const { library } = await ask(domain, "plugin/library_add", { request_id: newRequestId(), url });
  await loadLibraries(domain);
  const [only] = library.offers;
  if (library.single && only) usePluginPages.getState().show({ kind: "offer", ...offeredBy(domain, library, only) });
  else usePluginPages.getState().ask(null);
}

/** Reads a folder of this computer: one plugin opens its page, several are listed to choose from. */
export async function addFolder(domain: string): Promise<void> {
  const uploaded = await uploadFolder(domain);
  if (uploaded === null) return;
  const { offers } = await ask(domain, "plugin/preview", { package: uploaded.ref });
  const offered = offers.map((offer): Offered => ({ domain, offer, folder: uploaded.folder, source: { from: "package", package: uploaded.ref, path: offer.path } }));
  const [only] = offered;
  if (only && offered.length === 1) usePluginPages.getState().show({ kind: "offer", ...only });
  else usePluginPages.getState().ask({ kind: "choose", domain, offers: offered });
}

/** Opens an installed plugin's page and what it still needs from the person: signing in, then settings. */
export function openInstalled(domain: string, plugin: Plugin): void {
  const pages = usePluginPages.getState();
  pages.show({ kind: "plugin", domain, id: plugin.id });
  const kind = plugin.state === "needs_login" ? "login" : plugin.state === "needs_settings" ? "settings" : undefined;
  if (kind) pages.ask({ kind, domain, id: plugin.id });
}

export async function install({ domain, source, folder }: Offered, key?: string): Promise<void> {
  const { plugin } = await ask(domain, "plugin/install", { request_id: newRequestId(), source, ...(key !== undefined && { key }) });
  if (folder !== undefined) rememberFolder(plugin.id, folder);
  openInstalled(domain, plugin);
}

/** Runs another version of a plugin, and shows its page's dialog no more. */
export async function upgrade(domain: string, plugin: string, { source, folder }: Offered): Promise<void> {
  await ask(domain, "plugin/upgrade", { request_id: newRequestId(), plugin, source });
  if (folder !== undefined) rememberFolder(plugin, folder);
}

/** Updates to the version offered, by default its library's; one that asks for more says so first. */
export async function startUpgrade(domain: string, plugin: Plugin, given?: Offered): Promise<void> {
  const offered = given ?? offerFor(domain, plugin);
  if (!offered) throw new CoveError("not_found");
  const { manifest } = await ask(domain, "plugin/get", { plugin: plugin.id });
  const next = offered.offer.manifest;
  const added = additions(manifest, next);
  if (added) usePluginPages.getState().ask({ kind: "update", domain, id: plugin.id, version: next.version, added, offered });
  else await upgrade(domain, plugin.id, offered);
}

/** What a plugin's library offers of it now. */
export function offerFor(domain: string, plugin: Plugin): Offered | undefined {
  const library = usePluginPages.getState().libraries[domain]?.find((one) => one.id === plugin.library);
  const offer = library?.offers.find((one) => one.manifest.id === plugin.kind);
  return library && offer && offeredBy(domain, library, offer);
}

/** Reads the folder a plugin came from again and runs what is there now. */
export async function upgradeFromFolder(domain: string, plugin: Plugin): Promise<void> {
  const uploaded = await uploadFolder(domain, folderOf(plugin.id));
  if (uploaded === null) return;
  const { offers } = await ask(domain, "plugin/preview", { package: uploaded.ref });
  const offer = offers.find((one) => one.manifest.id === plugin.kind) ?? offers[0];
  if (offer) await startUpgrade(domain, plugin, { domain, offer, folder: uploaded.folder, source: { from: "package", package: uploaded.ref, path: offer.path } });
}

const FOLDERS = "cove.plugin-folders";

function folders(): Record<string, string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(FOLDERS) ?? "{}");
    return typeof kept === "object" && kept !== null ? (kept as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The folder on this computer a plugin was installed from. */
export const folderOf = (plugin: string): string | undefined => folders()[plugin];

function rememberFolder(plugin: string, folder: string): void {
  localStorage.setItem(FOLDERS, JSON.stringify({ ...folders(), [plugin]: folder }));
}
