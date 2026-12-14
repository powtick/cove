import type { JsonObject } from "@agent-bridge/protocol";
import { modelProfile } from "../../ops/agents.js";
import { includesSecret, parseEnv } from "../../ops/model-config.js";
import type { ModelProfile } from "../../ops/model-profile.js";
import type { ProviderModel } from "../../ops/types/provider.js";
import type { SecretBox } from "../../platform/crypto.js";
import type { SqlRunner } from "../../platform/db.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { LaunchParams } from "../sessions/launch-params.js";
import type { ServiceSelection } from "../sessions/model.js";
import { codexTable, modelOptions, openSecrets } from "./config.js";
import { getModel, listModels, selectedModel } from "./models-repo.js";
import { getPrivateProvider } from "./repo.js";

const CLAUDE_STANDARD_WINDOW = 200_000;
const AUTO_COMPACT_FRACTION = 0.75;
const CATALOG_OUTPUT_LIMIT = 10_000;

export async function serviceLaunchParams(deps: { db: SqlRunner; secretBox: SecretBox }, provider: string, agent: string | undefined, choice: ServiceSelection): Promise<Outcome<LaunchParams>> {
  const found = await getPrivateProvider(deps.db, provider, true);
  if (!found) return refuse("not_found");
  if (found.row.removed_at !== null) return refuse("service_removed");
  const profile = agent && modelProfile(agent);
  if (!profile || found.row.agent !== agent) return refuse("service_not_for_agent");
  const secrets = openSecrets(deps.secretBox, provider, found.sealed);
  if (!secrets) return refuse("invalid_secret", { field: "api_key" });
  const model = choice.model_id ? await getModel(deps.db, choice.model_id) : await selectedModel(deps.db, provider, choice.model);
  if (!model || model.provider !== provider) return refuse("service_removed");
  if (choice.model !== undefined && choice.model !== model.name) return refuse("conflict");
  const effort = choice.effort ?? model.default_effort;
  if (effort && !model.efforts.includes(effort)) return refuse("invalid_params");
  const options = modelOptions(agent, model.other ?? "");
  if (!options.ok || includesSecret([model, found.row.config_text], secrets)) return refuse("invalid_params");
  const input = { configText: found.row.config_text, model, effort, secrets, options: options.value };
  if (profile.format === "env") return envLaunch(profile, input);
  return tomlLaunch(profile, input, await listModels(deps.db, provider));
}

interface NativeLaunch {
  configText: string;
  model: ProviderModel;
  effort: string | null;
  secrets: Record<string, string>;
  options: Record<string, string | boolean | number>;
}

function envLaunch(profile: Extract<ModelProfile, { format: "env" }>, input: NativeLaunch): Outcome<LaunchParams> {
  const { model, effort, secrets } = input;
  const extra = parseEnv(input.configText);
  if (!extra.ok) return extra;
  const env: Record<string, string> = {
    ...Object.fromEntries(profile.credentials.map((k) => [k, ""])),
    ...extra.value,
    ...secrets,
    ...Object.fromEntries(Object.entries(input.options).map(([k, v]) => [k, String(v)])),
    [profile.model]: model.name,
  };
  for (const key of profile.defaults) env[key] ??= model.name;
  if (effort) env[profile.effort] = effort;
  else delete env[profile.effort];
  if (model.context_window > CLAUDE_STANDARD_WINDOW) {
    env[profile.context] = String(model.context_window);
    env[profile.compact] ??= String(Math.floor(model.context_window * AUTO_COMPACT_FRACTION));
  }
  return ok({ env: {}, scrub: [...profile.scrub, ...Object.keys(secrets)], settings_file: { env }, args: [profile.model_flag, model.name] });
}

function tomlLaunch(profile: Extract<ModelProfile, { format: "toml" }>, input: NativeLaunch, models: ProviderModel[]): Outcome<LaunchParams> {
  const { model, effort, secrets } = input;
  const table = codexTable(input.configText);
  if (!table?.options.env_key) return refuse("invalid_params");
  const key = table.options.env_key;
  const credential = secrets[key];
  if (!credential) return refuse("invalid_secret", { field: "api_key" });
  const prefix = "model_providers." + table.id + ".";
  const overrides: Record<string, unknown> = {
    model_provider: table.id,
    ...Object.fromEntries(Object.entries(table.options).map(([k, v]) => [prefix + k, v])),
    ...input.options,
    "shell_environment_policy.exclude": [key],
    ...(effort ? { [profile.effort]: effort } : {}),
  };
  if (!models.some((m) => m.id === model.id) || includesSecret(models, secrets)) return refuse("invalid_params");
  return ok({
    args: [profile.model_flag, model.name, ...Object.entries(overrides).flatMap(([k, v]) => ["-c", k + "=" + JSON.stringify(v)])],
    env: { [key]: credential },
    scrub: [...profile.scrub, key],
    model_catalog: { models: models.map(catalogEntry) },
  });
}

function catalogEntry(m: ProviderModel): JsonObject {
  return {
    slug: m.name,
    display_name: m.name,
    description: m.name,
    context_window: m.context_window,
    max_context_window: m.context_window,
    supported_reasoning_levels: m.efforts.map((effort) => ({ effort, description: effort })),
    default_reasoning_level: m.default_effort,
    input_modalities: m.image_input ? ["text", "image"] : ["text"],
    visibility: "list",
    supported_in_api: true,
    shell_type: "shell_command",
    priority: 0,
    base_instructions: "",
    supports_reasoning_summaries: false,
    support_verbosity: false,
    supports_parallel_tool_calls: false,
    truncation_policy: { mode: "tokens", limit: CATALOG_OUTPUT_LIMIT },
    experimental_supported_tools: [],
  };
}
