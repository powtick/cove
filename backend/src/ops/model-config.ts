// Native model configuration is data. The caller supplies its TOML parser and keeps credentials private.
import * as z from "zod";
import type { ModelProfile } from "./model-profile.js";
import { ModelName } from "./types/provider.js";

type EnvProfile = Extract<ModelProfile, { format: "env" }>;
type Values = Record<string, string>;
type ParseToml = (text: string) => unknown;
const ok = <T>(value: T) => ({ ok: true, value }) as const;
const configError = (): { ok: false; error: "invalid_params"; data?: never } => ({ ok: false, error: "invalid_params" });
const secretError = () => ({ ok: false, error: "invalid_secret", data: { field: "api_key" } }) as const;
type Outcome<T> = { ok: true; value: T } | ReturnType<typeof configError> | ReturnType<typeof secretError>;

const envName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const secretName = /key|token|secret/i;
const invalidValue = /[\x00\r\n]/;
const KEY_HINT_LENGTH = 4;
export function keyHint(credential: string): string | null {
  return credential.length > KEY_HINT_LENGTH ? credential.slice(-KEY_HINT_LENGTH) : null;
}

export function includesSecret(projected: unknown, secrets: Values): boolean {
  const needles = Object.values(secrets).filter(Boolean);
  function find(value: unknown): boolean {
    if (typeof value === "string") return needles.some((s) => value === s || (s.length > KEY_HINT_LENGTH && value.includes(s)));
    return typeof value === "object" && value !== null && Object.entries(value).some(([k, v]) => find(k) || find(v));
  }
  return find(projected);
}

function endpoint(raw: string, messages: boolean): string | undefined {
  const url = URL.parse(raw);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || url.search || /\s/.test(raw)) return undefined;
  // Codex appends /responses to its base. A configured /v1 base must survive a pasted /v1/responses.
  const path = url.pathname.replace(/\/+/g, "/").replace(/\/$/, "");
  const suffix = /(?:\/(?:v1|responses|messages|chat\/completions))+$/.exec(path)?.[0];
  if (!suffix) return url.origin + path;
  const version = !messages && suffix.split("/").includes("v1") ? "/v1" : "";
  return url.origin + path.slice(0, -suffix.length) + version;
}

/** Literal assignments only. Comments may follow a value; the shell never evaluates it. */
function envValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (raw.startsWith("'")) return /^'([^']*)'\s*(?:#.*)?$/.exec(raw)?.[1];
  if (raw.startsWith('"')) {
    const value = /^"((?:\\.|[^"\\])*)"\s*(?:#.*)?$/.exec(raw)?.[1];
    return value?.replace(/\\(["\\])/g, "$1");
  }
  return raw.replace(/\s+#.*$/, "").trimEnd();
}

export function parseEnv(text: string): Outcome<Values> {
  const entries = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    const name = m?.[1];
    const value = envValue(m?.[2]);
    if (!name || value === undefined || invalidValue.test(value) || entries.has(name)) return configError();
    entries.set(name, value);
  }
  return ok(Object.fromEntries(entries));
}

function envAllowed(profile: EnvProfile, name: string): boolean {
  return profile.prefixes.some((prefix) => name.startsWith(prefix)) || profile.allowed.some((key) => key === name);
}

function envText(env: Values): string {
  return Object.entries(env)
    .map(([k, v]) => k + "=" + JSON.stringify(v))
    .join("\n");
}

const ProviderOptions = z.strictObject({
  name: z.string().min(1),
  base_url: z.string(),
  wire_api: z.literal("responses").optional(),
  env_key: z.string().regex(envName).optional(),
  experimental_bearer_token: z.string().optional(),
  supports_websockets: z.boolean().optional(),
  supports_standalone_web_search: z.boolean().optional(),
  request_max_retries: z.int().nonnegative().optional(),
  stream_max_retries: z.int().nonnegative().optional(),
  stream_idle_timeout_ms: z.int().positive().optional(),
  requires_openai_auth: z.literal(false).optional(),
});
const TomlProvider = z.object({
  model_provider: z.string().optional(),
  model_providers: z.record(z.string().regex(/^[A-Za-z0-9_-]+$/), ProviderOptions),
});

export function providerTable(parsedToml: unknown) {
  const parsed = TomlProvider.safeParse(parsedToml);
  if (!parsed.success) return undefined;
  const { model_provider, model_providers } = parsed.data;
  const ids = Object.keys(model_providers);
  const id = model_provider ?? ids[0];
  if (ids.length !== 1 || !id || id !== ids[0]) return undefined;
  const options = model_providers[id];
  return options ? { id, options } : undefined;
}

interface EditedProvider {
  readonly config_text: string;
  readonly secrets: Values;
  readonly credential: string;
}

export function configureProvider(parseToml: ParseToml, profile: ModelProfile | undefined, text: string, apiKey?: string, previous: Values = {}): Outcome<EditedProvider> {
  if (!profile || text.includes("\0")) return configError();
  if (profile.format === "toml") return configureToml(profile, providerTable(parseToml(text)), apiKey, previous);
  return apiKey === undefined ? configureEnv(profile, text, previous) : configError();
}

function configureToml(profile: Extract<ModelProfile, { format: "toml" }>, table: ReturnType<typeof providerTable>, apiKey: string | undefined, previous: Values): Outcome<EditedProvider> {
  if (!table) return configError();
  const { experimental_bearer_token: pasted, ...options } = table.options;
  if (pasted !== undefined && apiKey !== undefined && pasted !== apiKey) return secretError();
  const keyName = options.env_key ?? profile.credential;
  const credential = apiKey ?? pasted ?? previous[keyName];
  if (!credential || invalidValue.test(credential)) return secretError();
  const base = endpoint(options.base_url, false);
  if (!base) return configError();
  const fields = { ...options, base_url: base, wire_api: "responses", env_key: keyName };
  const configText = [
    "[model_providers." + table.id + "]",
    ...Object.entries(fields)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => k + " = " + JSON.stringify(v)),
  ].join("\n");
  return ok({ config_text: configText, secrets: { [keyName]: credential }, credential });
}

function configureEnv(profile: EnvProfile, text: string, previous: Values): Outcome<EditedProvider> {
  const parsed = parseEnv(text);
  if (!parsed.ok) return parsed;
  const secrets = { ...previous };
  const env = new Map<string, string>();
  const credentials = profile.credentials;
  if (credentials.some((k) => parsed.value[k])) for (const k of credentials) delete secrets[k];
  for (const [key, value] of Object.entries(parsed.value)) {
    if (secretName.test(key)) {
      if (value) secrets[key] = value;
      else delete secrets[key];
    } else if (envAllowed(profile, key)) env.set(key, value);
    else return configError();
  }
  const base = endpoint(env.get(profile.endpoint) ?? "", true);
  if (!base) return configError();
  env.set(profile.endpoint, base);
  const active = credentials.flatMap((k) => (secrets[k] ? [secrets[k]] : []));
  const credential = active[0];
  if (active.length !== 1 || !credential) return secretError();
  if (!validDefaults(profile, env)) return configError();
  return ok({ config_text: envText(Object.fromEntries(env)), secrets, credential });
}

function validDefaults(profile: EnvProfile, env: Map<string, string>): boolean {
  return profile.defaults.every((key) => {
    const value = env.get(key);
    return value === undefined || ModelName.safeParse(value).success;
  });
}

const ModelToml = z.strictObject({
  model_verbosity: z.enum(["low", "medium", "high"]).optional(),
  model_reasoning_summary: z.enum(["auto", "concise", "detailed", "none"]).optional(),
  model_auto_compact_token_limit: z.int().positive().optional(),
  model_supports_reasoning_summaries: z.boolean().optional(),
  show_raw_agent_reasoning: z.boolean().optional(),
});
export function nativeOptions(parseToml: ParseToml, profile: ModelProfile | undefined, text: string): Outcome<Record<string, string | boolean | number>> {
  if (!profile) return configError();
  if (profile.format === "toml") {
    const options = ModelToml.safeParse(parseToml(text));
    if (!options.success) return configError();
    return ok(Object.fromEntries(Object.entries(options.data).flatMap(([k, v]) => (v === undefined ? [] : [[k, v] as const]))));
  }
  const parsed = parseEnv(text);
  if (!parsed.ok) return parsed;
  const valid = Object.entries(parsed.value).every(
    ([k, v]) => envAllowed(profile, k) && k !== profile.endpoint && k !== profile.model && k !== profile.effort && (!secretName.test(k) || (k === profile.context && /^\d+$/.test(v))),
  );
  if (!valid || !validDefaults(profile, new Map(Object.entries(parsed.value)))) return configError();
  return parsed;
}
