// Adapter-owned values, with Node supplying the data inspected on this machine.
import { EFFORT_LEVELS as AGY_EFFORT, modelOfLabel as agyModel, splitModel } from "@agent-bridge/adapter-agy";
import { EFFORT_LEVELS as CLAUDE_EFFORT } from "@agent-bridge/adapter-claude-code";
import { EFFORT_LEVELS as CODEX_EFFORT } from "@agent-bridge/adapter-codex";
import type { ConfigOption } from "@agent-bridge/protocol";
import * as z from "zod";
import { modelIdentity } from "../../ops/model-identity.js";
import { CLAUDE_MODEL_ALIASES } from "../../ops/model-profile.js";
import type { MenuModel } from "../../shared/schemas/model.js";

export interface LaunchConfigProbe {
  models?(models: MenuModel[]): void;
  read(path: string, format: "toml" | "json"): Promise<unknown>;
  command(args: readonly string[]): Promise<string | undefined>;
}

type Choice = NonNullable<ConfigOption["choices"]>[number];

const choices = (values: readonly string[]): Choice[] => values.map((value) => ({ value }));
/** Ultra and Persistent exist on some models only. The installed catalog lists them per model. */
const CODEX_COMMON_EFFORT = CODEX_EFFORT.filter((level) => level !== "ultra" && level !== "persistent");
const ModelSettings = z.object({
  model: z.string().min(1).optional(),
  env: z.record(z.string(), z.string()).optional(),
  effortLevel: z.string().optional(),
  model_reasoning_effort: z.string().optional(),
});
const CodexCache = z.object({
  models: z.array(
    z.object({
      slug: z.string().min(1),
      display_name: z.string().optional(),
      visibility: z.string().optional(),
      supported_reasoning_levels: z.array(z.object({ effort: z.string() })).optional(),
      default_reasoning_level: z.string().nullish(),
      input_modalities: z.array(z.string()).optional(),
    }),
  ),
});

function option(category: "model" | "effort", label: string, available: readonly Choice[], value?: string): ConfigOption {
  const options = new Map(available.map((choice) => [choice.value, choice]));
  if (value !== undefined && !options.has(value)) options.set(value, { value });
  return {
    id: category,
    category,
    label,
    ...(value === undefined ? {} : { value }),
    value_source: value === undefined ? "unknown" : "launch",
    choices: [...options.values()],
    settable: true,
    applies: "now",
  };
}

function reportMenu(probe: LaunchConfigProbe, config: ConfigOption[], details: ReadonlyMap<string, Partial<MenuModel>>, images: boolean): ConfigOption[] {
  const efforts = config.find((o) => o.id === "effort");
  const rows = new Map<string, MenuModel>();
  for (const { value: name } of config.find((o) => o.id === "model")?.choices ?? []) {
    const meta = details.get(name);
    const id = modelIdentity(name);
    if (rows.has(id) && name !== id) continue;
    const levels = meta?.efforts ?? (efforts?.choices ?? []).map((c) => c.value);
    const selected = meta?.default_effort ?? efforts?.value;
    rows.set(id, { name, efforts: levels, default_effort: selected && levels.includes(selected) ? selected : null, image_input: meta?.image_input ?? images });
  }
  probe.models?.([...rows.values()]);
  return config;
}

export async function codexLaunchChoices(probe: LaunchConfigProbe): Promise<ConfigOption[]> {
  const settings = ModelSettings.safeParse(await probe.read(".codex/config.toml", "toml")).data;
  const catalog = CodexCache.safeParse(await probe.read(".codex/models_cache.json", "json")).data;
  const models = (catalog?.models ?? [])
    .filter((m) => m.visibility === "list")
    .map((m) => ({
      value: m.slug,
      ...(m.display_name === undefined ? {} : { label: m.display_name }),
    }));
  const details = new Map(
    (catalog?.models ?? []).map((m) => [
      m.slug,
      {
        ...(m.supported_reasoning_levels ? { efforts: m.supported_reasoning_levels.map((l) => l.effort) } : {}),
        ...(m.default_reasoning_level ? { default_effort: m.default_reasoning_level } : {}),
        image_input: m.input_modalities?.includes("image") ?? false,
      },
    ]),
  );
  return reportMenu(probe, [option("model", "Model", models, settings?.model), option("effort", "Reasoning effort", choices(CODEX_COMMON_EFFORT), settings?.model_reasoning_effort)], details, false);
}

export async function agyLaunchChoices(probe: LaunchConfigProbe): Promise<ConfigOption[]> {
  const settings = ModelSettings.safeParse(await probe.read(".gemini/antigravity-cli/settings.json", "json")).data;
  const table = await probe.command(["models"]);
  const byFamily = new Map<string, Set<string>>();
  const installed = new Map<string, Choice>();
  const availableLevels = new Set<string>();
  for (const line of table?.split("\n") ?? []) {
    // The CLI prints one exact id and its human label separated by a tab.
    const entry = /^([a-zA-Z0-9][a-zA-Z0-9_.-]*)\t(.+)$/.exec(line.trim());
    const [, id, label] = entry ?? [];
    if (id === undefined || label === undefined) continue;
    const { family, effort } = splitModel(id);
    const levels = byFamily.get(family) ?? new Set<string>();
    if (effort) {
      availableLevels.add(effort);
      levels.add(effort);
    }
    byFamily.set(family, levels);
    installed.set(family, { value: family, label: label.replace(/\s*\((Low|Medium|High|XHigh|Max)\)$/, "") });
  }
  const selected = settings?.model === undefined ? undefined : agyModel(settings.model);
  const current = selected === undefined ? undefined : splitModel(selected);
  const levels = availableLevels.size ? AGY_EFFORT.filter((level) => availableLevels.has(level)) : AGY_EFFORT;
  return reportMenu(
    probe,
    [option("model", "Model", [...installed.values()], current?.family), option("effort", "Reasoning effort", choices(levels), current?.effort)],
    new Map([...byFamily].map(([family, levels]) => [family, { efforts: AGY_EFFORT.filter((level) => levels.has(level)) }])),
    true,
  );
}

export async function claudeLaunchChoices(probe: LaunchConfigProbe): Promise<ConfigOption[]> {
  const settings = ModelSettings.safeParse(await probe.read(".claude/settings.json", "json")).data;
  const builtins = Object.keys(CLAUDE_MODEL_ALIASES).map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));
  const aliases = Object.values(CLAUDE_MODEL_ALIASES).flatMap((key) => {
    const name = settings?.env?.[key];
    return name && !Object.hasOwn(CLAUDE_MODEL_ALIASES, name) ? [{ value: name }] : [];
  });
  return reportMenu(
    probe,
    [option("model", "Model", [...builtins, ...aliases], settings?.model), option("effort", "Reasoning effort", choices(CLAUDE_EFFORT), settings?.effortLevel)],
    new Map(),
    true,
  );
}
