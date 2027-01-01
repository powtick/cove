// Plugins in a browser tab (the dev preview): a hub that lives in memory and answers the same requests. Signing in takes
// any value; `wrong` is refused, to see the step come back with its error.
import type { OpParams, OpResult, Plugin, PluginEvent, PluginLibrary, PluginLoginStep, PluginManifest, PluginOffer, PluginSettings } from "@cove/backend/ops";
import { PluginApprovalResultSchema } from "@cove/backend/ops";
import samplesEn from "@design/fixtures/plugins.en.json";
import samplesZh from "@design/fixtures/plugins.json";
import { create } from "zustand";
import { CoveError } from "../data/link";
import { eventData, eventDemo, receiptOf, sampleDestinations, sampleHistory } from "../events/sample";
import { sampleCard } from "../inbox/sampleCard";
import { recordAction, useStore } from "../store";
import type { Ask, PluginOp } from "./api";

interface Kept {
  readonly inbox?: OpResult<"plugin/get">["inbox"];
  readonly manifest: PluginManifest;
  readonly settings: PluginSettings;
  readonly events: readonly PluginEvent[];
  readonly has_data?: boolean;
}

interface Sample {
  readonly plugins: Readonly<Record<string, Readonly<Record<string, Plugin>>>>;
  readonly kept: Readonly<Record<string, Kept>>;
  readonly libraries: Readonly<Record<string, readonly PluginLibrary[]>>;
}

type Installed = { kind: string; account: string; state: string; settings?: PluginSettings; update?: string; last_event_at?: string; has_data?: boolean };
type Event = { type: string; title: string; source: string; at: string; summary?: string; body?: string; link?: { label: string; url: string } };
interface Data {
  manifests: Record<string, PluginManifest>;
  installed: Record<string, Installed[]>;
  events: Event[];
  library: { domain: string; name: string; url: string; offers: string[] };
  /** Newer versions a library has of what is installed. */
  newer: Record<string, PluginManifest>;
  login: Extract<PluginLoginStep, { kind: "form" }>["fields"];
}

/** The one place where the sample crosses over from the types JSON gives it. */
const typed = (sample: unknown) => sample as Data;
const data = () => typed(useStore.getState().lang === "zh" ? samplesZh : samplesEn);
const now = () => useStore.getState().snap.now;
const offerOf = (manifest: PluginManifest): PluginOffer => ({ path: `plugins/${manifest.id}`, manifest });

function viewOf(id: string, key: string, manifest: PluginManifest, more: Partial<Plugin>): Plugin {
  return {
    id,
    kind: manifest.id,
    key,
    name: manifest.name,
    description: manifest.description,
    installed_version: manifest.version,
    state: "running",
    tools: manifest.tools.map(({ name, title }) => ({ name, title })),
    has_login: manifest.login,
    has_settings: manifest.config.length > 0,
    created_at: now(),
    version: 1,
    ...more,
  };
}

function eventOf(plugin: string, i: number, { source, ...event }: Event): PluginEvent {
  return { ...event, id: `${plugin}-${i}`, plugin, received_at: event.at, source: { id: source, name: source } };
}

function accountSample(plugins: Record<string, Record<string, Plugin>>, kept: Record<string, Kept>, manifests: Data["manifests"]) {
  if (typeof location === "undefined" || !plugins.studio?.mail || !kept.mail || !manifests.github) return;
  const mode = new URLSearchParams(location.search).get("accounts");
  if (!mode) return;
  const { lang } = useStore.getState();
  const fixture = lang === "zh" ? samplesZh.mail : samplesEn.mail;
  const empty = mode === "empty" || mode === "failed";
  const accounts = (empty ? [] : mode === "one" ? fixture.names.slice(0, 1) : fixture.names).map((name, i) => ({
    id: name,
    name,
    state: i === 1 ? ("login_expired" as const) : ("running" as const),
    version: 1,
    slot: name,
  }));
  const manifest = {
    ...kept.mail.manifest,
    login: true,
    description: fixture.description,
    config: manifests.github.config,
    tools: fixture.tools.map(([name, title]) => ({
      name: name ?? "",
      title: title ?? "",
      description: title ?? "",
      input_schema: { type: "object" as const, properties: {} },
      access: "read" as const,
    })),
  };
  plugins.studio.mail = viewOf("mail", "mail", manifest, {
    accounts,
    account: accounts[0],
    icon: "mail",
    ...(mode === "failed" ? { state: "failed", problem: "Connection refused" } : empty ? { state: "needs_login" } : {}),
  });
  const input = kept.mail.events;
  const events = Array.from({ length: empty ? 0 : 36 }, (_, i) => {
    const base = input[i % input.length];
    if (!base) throw new Error("Missing sample history");
    const account = accounts[(i + 2) % accounts.length];
    const project = i % 6 === 0;
    return { ...base, id: "account-event-" + i, account, source: { id: project ? "project" : "INBOX", name: project ? fixture.project : fixture.inbox } };
  });
  kept.mail = { ...kept.mail, manifest, events };
}
function fresh(): Sample {
  const { dataset } = useStore.getState();
  const { manifests, installed, events, library, newer } = data();
  if (dataset === "empty") return { plugins: {}, kept: {}, libraries: {} };
  const plugins: Record<string, Record<string, Plugin>> = {};
  const kept: Record<string, Kept> = {};
  const from = { id: `library-${library.domain}`, url: library.url, name: library.name, single: false, skipped: [], checked_at: now() };
  const offers = [...Object.values(newer), ...library.offers.flatMap((id) => (manifests[id] ? [manifests[id]] : []))].map(offerOf);
  for (const [domain, list] of Object.entries(installed)) {
    plugins[domain] = {};
    for (const [i, { kind, account, settings = {}, state, has_data = false, ...more }] of list.entries()) {
      const manifest = manifests[kind];
      if (!manifest) continue;
      const id = `${domain}-${kind}`;
      plugins[domain][id] = viewOf(id, kind, manifest, { ...more, state, account: { id: account, name: account }, created_at: `2026-11-0${i + 1}T08:00:00Z`, library: from.id });
      kept[id] = { manifest, settings, has_data, events: kind === "github" ? events.map((event, n) => eventOf(id, n, event)) : [] };
    }
  }
  if (typeof location !== "undefined" && new URLSearchParams(location.search).has("card") && plugins.studio && manifests.github) {
    const manifest = {
      ...manifests.github,
      name: sampleCard(useStore.getState().lang).plugin,
      id: "mail",
      version: "0.2.1",
      description: sampleCard(useStore.getState().lang).title,
      tools: [],
      config: [],
      hosts: [],
      events: eventDemo() ? [eventData(useStore.getState().lang).type] : [],
    };
    plugins.studio.mail = viewOf("mail", "mail", manifest, { icon: "mail", account: { id: "sample", name: "team@example.org" } });
    kept.mail = { manifest, settings: {}, inbox: manifest.events.map(({ type }) => ({ type })), events: eventDemo() ? sampleHistory(useStore.getState().lang) : [], has_data: false };
  }
  accountSample(plugins, kept, manifests);
  return { plugins, kept, libraries: { [library.domain]: [{ ...from, offers }] } };
}

export const usePluginSample = create<Sample>()(() => ({ plugins: {}, kept: {}, libraries: {} }));
usePluginSample.setState(fresh());
useStore.subscribe((s, prev) => {
  if (s.dataset !== prev.dataset || s.lang !== prev.lang) usePluginSample.setState(fresh());
});

/** Those received up to an event, itself first: they are kept the newest first. */
export const since = (events: readonly PluginEvent[], through: string) =>
  events.slice(
    Math.max(
      0,
      events.findIndex((event) => event.id === through),
    ),
  );

/** What a card showed of an entry becomes one of its own; what came later stays. */
export function splitEntry(plugin: string, entry: string, through: string): string {
  const part = `${entry}/${through}`;
  const kept = usePluginSample.getState().kept[plugin];
  if (kept) {
    const shown = new Set(since(kept.events, through));
    usePluginSample.setState((s) => ({ kept: { ...s.kept, [plugin]: { ...kept, events: kept.events.map((e) => (e.entry === entry && shown.has(e) ? { ...e, entry: part } : e)) } } }));
  }
  return part;
}

const form = (): PluginLoginStep => ({ kind: "form", fields: data().login });

/** The folder “Local Folder” picks in the preview. */
export const sampleFolder = () => Promise.resolve({ ref: "sample-package", folder: "~/code/my-plugins" });

class Domain {
  readonly #domain: string;
  constructor(domain: string) {
    this.#domain = domain;
  }

  find(ref: string): Plugin {
    const plugin = usePluginSample.getState().plugins[this.#domain]?.[ref];
    if (!plugin) throw new CoveError("not_found");
    return plugin;
  }

  put(plugin: Plugin, kept?: Partial<Kept>): { plugin: Plugin } {
    const next = { ...plugin, version: plugin.version + 1 };
    usePluginSample.setState((s) => {
      const before = s.kept[plugin.id];
      const after = kept && { manifest: data().manifests[plugin.kind] as PluginManifest, settings: {}, events: [], ...before, ...kept };
      return { plugins: { ...s.plugins, [this.#domain]: { ...s.plugins[this.#domain], [plugin.id]: next } }, ...(after && { kept: { ...s.kept, [plugin.id]: after } }) };
    });
    return { plugin: next };
  }

  remove(id: string): void {
    usePluginSample.setState((s) => {
      const { [id]: _, ...left } = s.plugins[this.#domain] ?? {};
      return { plugins: { ...s.plugins, [this.#domain]: left } };
    });
  }

  /** What a plugin is once nothing is in its way any more. */
  settled(plugin: Plugin): Plugin["state"] {
    if (plugin.has_login && !plugin.account) return "needs_login";
    const { manifest, settings = {} } = usePluginSample.getState().kept[plugin.id] ?? {};
    const missing = manifest?.config.some((field) => field.required && !(settings[field.key] as string | string[] | undefined)?.length);
    return missing ? "needs_settings" : "running";
  }

  install({ source, key }: OpParams<"plugin/install">): { plugin: Plugin } {
    const manifest = data().manifests[source.path.split("/").at(-1) ?? ""];
    if (!manifest) throw new CoveError("not_found");
    const id = `${this.#domain}-${key ?? manifest.id}`;
    if (usePluginSample.getState().plugins[this.#domain]?.[id]) throw new CoveError("name_taken");
    const plugin = viewOf(id, key ?? manifest.id, manifest, source.from === "library" ? { library: source.library } : {});
    this.put(plugin, { manifest });
    return this.put({ ...plugin, state: this.settled(plugin) });
  }

  answer({ plugin: ref, turn, values }: OpParams<"plugin/login_answer">): void {
    const plugin = this.find(ref);
    if (plugin.accounts) {
      const name = values.name ?? "";
      const accounts = plugin.adding
        ? [...plugin.accounts, { name, id: name, slot: name, version: 1, state: "running" as const }]
        : plugin.accounts.map((a) => (a.login ? { ...a, login: undefined, state: "running" as const } : a));
      this.put({ ...plugin, adding: undefined, accounts });
      return;
    }
    const login = plugin.login;
    if (!login) throw new CoveError("expired");
    if (Object.values(values).includes("wrong")) this.put({ ...plugin, login: { ...login, turn: turn + 1, error: "It does not accept this." } });
    else {
      const { login: _, last_event_at: __, ...signedIn } = plugin;
      const next = { ...signedIn, account: plugin.account ?? { id: values.name ?? "", name: values.name ?? "" } };
      this.put({ ...next, state: this.settled(next) });
    }
  }

  libraries(): readonly PluginLibrary[] {
    return usePluginSample.getState().libraries[this.#domain] ?? [];
  }

  setLibraries(libraries: readonly PluginLibrary[]): void {
    usePluginSample.setState((s) => ({ libraries: { ...s.libraries, [this.#domain]: libraries } }));
  }

  addLibrary(url: string): PluginLibrary {
    if (url.split("/").length < 5) throw new CoveError("library_unreachable", { reason: "bad_address" });
    if (url.includes("empty")) throw new CoveError("plugin_invalid", { field: "cove-plugin.json", reason: "missing" });
    const known = this.libraries().find((one) => one.url === url);
    if (known) return known;
    const { manifests, library } = data();
    const single = url.includes("single");
    const offers = (single ? ["rss"] : library.offers).flatMap((id) => (manifests[id] ? [offerOf(manifests[id])] : []));
    const added: PluginLibrary = { id: `library-${this.#domain}-${this.libraries().length}`, url, name: library.name, single, offers, skipped: [], checked_at: now() };
    this.setLibraries([...this.libraries(), added]);
    return added;
  }

  events({ plugin, account, type, after, event: id, entry, through, source, key, with_sources, limit = 50 }: OpParams<"plugin/events">): OpResult<"plugin/events"> {
    const received = usePluginSample.getState().kept[plugin]?.events ?? [];
    const seen = through === undefined ? received : since(received, through);
    const ofType = seen.filter((event) => type === undefined || event.type === type);
    const all = ofType.filter(
      (e) => (!account || e.account?.id === account) && (!id || id === e.id) && (!entry || e.entry === entry) && (!key || key === e.key) && (!source || source === e.source?.id),
    );
    const sources = [...new Map(ofType.flatMap((e) => (e.source ? [[JSON.stringify([e.account?.id, e.source.id]), { ...e.source, account: e.account?.id }] as const] : []))).values()];
    const from = after === undefined ? 0 : all.findIndex((event) => event.id === after) + 1;
    const items = all.slice(from, from + limit);
    const last = items.at(-1);
    return {
      items: [...items],
      total: all.length,
      ...(with_sources && { sources }),
      cursor: { epoch: 1, seq: 0 },
      ...(last && from + limit < all.length && { next: last.id }),
      ...(id !== undefined && items[0] && this.#about(items[0], received)),
    };
  }

  /** What only a card asks for: where an event can go, how many wait with it, and its last hand-over. */
  #about(event: PluginEvent, received: readonly PluginEvent[]): Partial<OpResult<"plugin/events">> {
    const { snap, lang } = useStore.getState();
    const receipt = receiptOf(event.id);
    return {
      destinations: sampleDestinations(snap, lang, event, received),
      ...(event.entry !== undefined && { entry_count: since(received, event.id).filter((e) => e.entry === event.entry).length }),
      ...(receipt !== undefined && { delivery_id: receipt }),
    };
  }

  test(ref: string, type: string): PluginEvent {
    const { manifest, events, inbox } = usePluginSample.getState().kept[ref] ?? {};
    const kind = manifest?.events.find((one) => one.type === type);
    const name = kind?.name ?? type;
    const rule = inbox?.find((one) => one.type === type);

    const event: PluginEvent = {
      id: `${ref}-test-${events?.length ?? 0}`,
      plugin: ref,
      type,
      at: now(),
      received_at: now(),
      title: name,
      ...kind?.sample,
      test: true,
    };
    if (rule && (!rule.sources || rule.sources.some((s) => s.id === event.source?.id))) {
      // One of the same thread joins those that wait.
      const thread = events?.find((e) => e.entry !== undefined && e.key !== undefined && e.key === event.key && e.source?.id === event.source?.id);
      event.entry = thread?.entry ?? ref + "-pending-" + events?.length;
      event.version = 1;
    }
    this.put(this.find(ref), { events: [event, ...(events ?? [])] });
    return event;
  }
}

type Answers = { readonly [N in PluginOp]?: (domain: Domain, params: OpParams<N>) => OpResult<N> };

const ANSWERS: Answers = {
  "plugin/get": (domain, { plugin }) => {
    const kept = usePluginSample.getState().kept[plugin];
    if (!kept) throw new CoveError("not_found");
    return { plugin: domain.find(plugin), manifest: kept.manifest, settings: kept.settings, inbox: kept.inbox ?? [], has_data: kept.has_data === true };
  },
  "plugin/library_list": (domain) => ({ items: [...domain.libraries()] }),
  "plugin/library_add": (domain, { url }) => ({ library: domain.addLibrary(url) }),
  "plugin/library_refresh": (domain, { library }) => {
    const found = domain.libraries().find((one) => one.id === library);
    if (!found) throw new CoveError("not_found");
    return { library: found };
  },
  "plugin/library_remove": (domain, { library }) => {
    domain.setLibraries(domain.libraries().filter((one) => one.id !== library));
    return {};
  },
  "plugin/preview": (_, params) => ({ package: params.package, offers: [offerOf(data().manifests.rss as PluginManifest)] }),
  "plugin/install": (domain, params) => domain.install(params),
  "plugin/upgrade": (domain, { plugin }) => {
    const { update, ...found } = domain.find(plugin);
    const manifest = data().newer[found.kind] ?? (data().manifests[found.kind] as PluginManifest);
    return domain.put({ ...found, installed_version: update ?? found.installed_version }, { manifest });
  },
  "plugin/update": (domain, { plugin, settings, enabled, inbox, account }) => {
    const found = domain.find(plugin);
    if (inbox) {
      const kept = usePluginSample.getState().kept[plugin];
      const { enabled: on, ...rule } = inbox;
      const rest = (kept?.inbox ?? []).filter((r) => r.type !== rule.type);
      const events = kept?.events.map((e) => (e.type !== rule.type || (on && (!rule.sources || rule.sources.some((s) => s.id === e.source?.id))) ? e : { ...e, entry: undefined })) ?? [];
      return domain.put(found, { inbox: on ? [...rest, rule] : rest, events });
    }
    if (account && found.accounts)
      return domain.put({
        ...found,
        accounts: found.accounts.map((a) => (a.id === account ? { ...a, version: a.version + 1, state: enabled === undefined ? a.state : enabled ? "running" : "disabled" } : a)),
      });
    if (settings) domain.put(found, { settings: settings as PluginSettings });
    return domain.put({ ...found, state: enabled === false ? "disabled" : domain.settled(found) });
  },
  "plugin/config_options": (_, { key }) => ({ options: key === "repositories" ? ["harbor", "lantern", "tidepool"].map((value) => ({ value, label: value })) : [] }),
  "plugin/restart": (domain, { plugin }) => domain.put({ ...domain.find(plugin), state: domain.settled(domain.find(plugin)) }),
  "plugin/sign_out": (domain, { plugin, account }) => {
    const root = domain.find(plugin);
    if (account && root.accounts) {
      const accounts = root.accounts.filter((a) => a.id !== account);
      return domain.put({ ...root, accounts, account: accounts[0] }, { events: usePluginSample.getState().kept[plugin]?.events.filter((e) => e.account?.id !== account) ?? [] });
    }
    const { account: _, ...found } = domain.find(plugin);
    return domain.put({ ...found, state: "needs_login" });
  },
  "plugin/remove": (domain, { plugin }) => {
    domain.remove(plugin);
    return {};
  },
  "plugin/login_start": (domain, { plugin, add, account }) => {
    const root = domain.find(plugin);
    if (!root.accounts) return domain.put({ ...root, login: { id: "sign-in", turn: 1, step: form() } });
    const fixture = useStore.getState().lang === "zh" ? samplesZh.mail : samplesEn.mail;
    const step: PluginLoginStep = {
      kind: "form",
      fields: fixture.fields.map((label, i) => ({ key: ["name", "token", "imap", "smtp"][i] ?? label, label, required: i < 2, ...(i === 1 && { type: "password" as const }) })),
    };
    const login = { id: "sign-in", turn: 1, step };
    return domain.put(add ? { ...root, adding: login } : { ...root, accounts: root.accounts.map((a) => (a.id === account ? { ...a, login } : a)) });
  },
  "plugin/login_answer": (domain, params) => {
    domain.answer(params);
    return {};
  },
  "plugin/login_cancel": (domain, { plugin }) => {
    const { login: _, ...found } = domain.find(plugin);
    domain.put({ ...found, adding: undefined });
    return {};
  },
  "plugin/recent": (domain, { plugin }) => ({ events: domain.events({ plugin, limit: 3 }).items }),
  "plugin/events": (domain, params) => domain.events(params),
  // Who got them is worked out where the sample's sessions are (events/sample-delivery.ts).
  "plugin/deliver": (_, { request_id }) => ({ session: "", input_id: request_id }),
  "plugin/send_test": (domain, { plugin, type }) => ({ event: domain.test(plugin, type) }),
  "plugin/approval": () => {
    const result = PluginApprovalResultSchema.safeParse(sampleCard(useStore.getState().lang));
    if (!result.success) throw new CoveError("bad_response");
    return result.data;
  },
  "plugin/answer": () => ({}),
  "plugin/call_tool": (_, params) => ({ content: [{ type: "text", text: JSON.stringify(params.arguments, null, 2) }] }),
  "plugin/logs": () => ({
    lines: [
      { at: now(), text: "started" },
      { at: now(), text: "poll 200 84ms" },
    ],
  }),
};

/** What only reads, or was not asked by a person, stays out of the record of actions. */
const QUIET = /\/(approval|get|icon|library_list|events|recent|logs|config_options|preview|library_refresh)$/;

export const sampleAsk: Ask = async (domain, op, params) => {
  if (!QUIET.test(op))
    recordAction({
      action: op,
      domain,
      ...("approval" in params && { entry: params.approval }),
      ...("plugin" in params && { plugin: String(params.plugin) }),
      ...(op === "plugin/deliver" && { sent: params as OpParams<"plugin/deliver"> }),
      ...("delete_data" in params && { delete_data: true }),
    });
  const answer = ANSWERS[op];
  if (!answer) throw new CoveError("not_found");
  return answer(new Domain(domain), params);
};
