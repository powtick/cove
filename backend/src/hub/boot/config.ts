// The hub's start-up configuration (docs/architecture/deployment.md “Hub configuration”): where to listen, the addresses
// clients and nodes are given, and the database. Each value is taken from the first of command line, environment,
// `config.json` and the default that has it; this is the only place that decides. Everything else the domain
// decides lives in `domain_settings`.
import * as z from "zod";

import { DEFAULT_MODULES, type HubModule, HubModuleValues } from "../../ops/modules.js";
import { DEFAULT_PORT, RELEASE_API, RELEASE_REPOSITORY } from "../../shared/constants.js";
import { type ApnsConfig, ApnsConfigSchema } from "../../shared/schemas/push.js";

/** Names an installed `config.json` or service definition may still give a module. */
const RENAMED_MODULES: Readonly<Record<string, HubModule>> = { schedules: "automations" };
const ModuleNameSchema = z.preprocess((name) => (typeof name === "string" ? (RENAMED_MODULES[name] ?? name) : name), HubModuleValues);

export const ReleaseSourceSchema = z.object({
  repository: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/)
    .default(RELEASE_REPOSITORY),
  api_url: z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return !url.username && !url.password && !url.search && !url.hash;
    })
    .default(RELEASE_API),
});
export type ReleaseSource = z.infer<typeof ReleaseSourceSchema>;

/** What `config.json` may hold. Keys it does not know are left alone, so an older hub reads a newer file. */
export const HubConfigFileSchema = z.object({
  listen: z.string().optional().describe("`host:port` to listen on."),
  lan_addr: z.string().min(1).optional(),
  relay_addr: z.string().min(1).optional(),
  addrs: z.array(z.string().min(1)).optional().describe("Advertised host:port entries. Include auto to append discovered addresses."),
  apns: ApnsConfigSchema.optional(),
  release: ReleaseSourceSchema.optional(),
  modules: z.array(ModuleNameSchema).optional(),
  database_url: z.string().min(1).optional().describe("`postgres://…`; a password in it goes into backups' key bundle."),
});
export type HubConfigFile = z.infer<typeof HubConfigFileSchema>;

/** One source of values: the command line, the environment, or the file. */
export interface HubConfigValues {
  readonly listen?: string | undefined;
  readonly addrs?: readonly string[] | undefined;
  readonly lan_addr?: string | undefined;
  readonly relay_addr?: string | undefined;
  readonly apns?: ApnsConfig | undefined;
  readonly release?: ReleaseSource | undefined;
  readonly modules?: readonly string[] | undefined;
  readonly database_url?: string | undefined;
}

export interface HubConfig {
  readonly listen: { readonly hostname: string; readonly port: number };
  /** Manual entries take priority. An empty list or an explicit auto enables discovery. */
  readonly addrs: readonly string[];
  readonly lan_first?: boolean;
  readonly apns?: ApnsConfig;
  readonly release?: ReleaseSource;
  readonly modules: readonly HubModule[];
  readonly database_url: string;
}

const ANY_IPV4 = "0.0.0.0";
const ANY_IPV6 = "::";
const AUTO = "auto";
const DEFAULT_LISTEN = `${ANY_IPV4}:${DEFAULT_PORT}`;
const MAX_PORT = 65_535;

export type ConfigOutcome = { readonly ok: true; readonly config: HubConfig } | { readonly ok: false; readonly error: string };

/** `sources` from the strongest (command line) to the weakest (the file). */
export function resolveHubConfig(sources: readonly HubConfigValues[]): ConfigOutcome {
  const first = <K extends keyof HubConfigValues>(key: K): HubConfigValues[K] => sources.find((s) => s[key] !== undefined)?.[key];
  const listen = parseHostPort(first("listen") ?? DEFAULT_LISTEN);
  if (listen === undefined) return { ok: false, error: `listen must be host:port, got ${JSON.stringify(first("listen"))}` };
  // A source supplies the complete route so a CLI override cannot inherit an unwanted relay.
  const advertised = sources.find((s) => s.addrs !== undefined || s.lan_addr !== undefined || s.relay_addr !== undefined);
  const lan = advertised?.lan_addr;
  const relay = advertised?.relay_addr;
  if (lan !== undefined && (!parseHostPort(lan) || advertised?.addrs !== undefined)) return { ok: false, error: "lan_addr must be host:port and replaces addrs" };
  if (relay !== undefined && (!lan || !parseHostPort(relay) || relay === lan)) return { ok: false, error: "relay_addr requires a distinct lan_addr and must be host:port" };
  const addrs = lan ? (relay ? [lan, relay] : [lan]) : (advertised?.addrs ?? []);
  const bad = addrs.find((a) => a !== AUTO && parseHostPort(a) === undefined);
  if (bad !== undefined) return { ok: false, error: `every address must be host:port or auto, got ${JSON.stringify(bad)}` };
  const url = first("database_url");
  if (url === undefined) return { ok: false, error: "database_url is not set (config.json, COVE_DATABASE_URL or --database-url)" };
  const modules = z.array(ModuleNameSchema).safeParse(first("modules") ?? DEFAULT_MODULES);
  if (!modules.success) return { ok: false, error: "unknown hub module" };
  const apns = first("apns");
  const release = first("release");
  return {
    ok: true,
    config: { ...(release && { release }), ...(apns && { apns }), modules: [...new Set(modules.data)], listen, addrs: [...addrs], ...(lan && { lan_first: true }), database_url: url },
  };
}

/** `config.json` as read from disk; `undefined` when there is none. */
export function parseConfigFile(text: string | undefined): { readonly ok: true; readonly file: HubConfigFile } | { readonly ok: false; readonly error: string } {
  if (text === undefined) return { ok: true, file: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "config.json is not JSON" };
  }
  const parsed = HubConfigFileSchema.safeParse(raw);
  return parsed.success ? { ok: true, file: parsed.data } : { ok: false, error: `config.json: ${z.prettifyError(parsed.error)}` };
}

/** `host:port`, `[v6]:port`: the port is required. */
export function parseHostPort(text: string): { readonly hostname: string; readonly port: number } | undefined {
  const match = /^(\[[0-9A-Fa-f:.]+\]|[^\s:[\]]+):([0-9]{1,5})$/.exec(text);
  if (match === null) return undefined;
  const [, host = "", portText = ""] = match;
  const port = Number(portText);
  if (port < 1 || port > MAX_PORT) return undefined;
  return { hostname: host.startsWith("[") ? host.slice(1, -1) : host, port };
}

type AddressConfig = Pick<HubConfig, "listen" | "addrs">;

export function discoversInterfaces({ listen, addrs }: AddressConfig): boolean {
  return (listen.hostname === ANY_IPV4 || listen.hostname === ANY_IPV6) && (addrs.length === 0 || addrs.includes(AUTO));
}

/** Keep the configured order and restrict discovery to the listener's address family. */
export function addressesOf(config: AddressConfig, hosts: readonly string[]): string[] {
  const { listen, addrs } = config;
  const result = new Set(addrs.filter((addr) => addr !== AUTO));
  if (discoversInterfaces(config)) {
    for (const hostname of hosts) {
      if (listen.hostname === ANY_IPV4 && hostname.includes(":")) continue;
      result.add(localAddress({ hostname, port: listen.port }));
    }
  } else if (addrs.includes(AUTO)) result.add(localAddress(listen));
  return result.size > 0 ? [...result] : [localAddress(listen)];
}

/** The direct installer can use the actual listener without depending on routing to an advertised address. */
export function localAddress(listen: HubConfig["listen"]): string {
  const { hostname: bindHost } = listen;
  const host = bindHost === ANY_IPV4 ? "127.0.0.1" : bindHost === ANY_IPV6 ? "::1" : bindHost;
  return (host.includes(":") ? "[" + host + "]" : host) + ":" + listen.port;
}
