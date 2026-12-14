/** Built-in model order and the settings keys that can add subscription aliases. */
export const CLAUDE_MODEL_ALIASES = {
  opus: "ANTHROPIC_DEFAULT_OPUS_MODEL",
  fable: "ANTHROPIC_DEFAULT_FABLE_MODEL",
  sonnet: "ANTHROPIC_DEFAULT_SONNET_MODEL",
  haiku: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
} as const;

/** Agent registration and launch capabilities, also available to API clients. */
export const ENV_PROFILE = {
  format: "env",
  efforts: ["low", "medium", "high", "xhigh", "max"],
  prefixes: ["ANTHROPIC_", "CLAUDE_CODE_"],
  allowed: ["ENABLE_TOOL_SEARCH", "API_TIMEOUT_MS"],
  endpoint: "ANTHROPIC_BASE_URL",
  credentials: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"],
  model_flag: "--model",
  model: "ANTHROPIC_MODEL",
  effort: "CLAUDE_CODE_EFFORT_LEVEL",
  defaults: [...Object.values(CLAUDE_MODEL_ALIASES), "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"],
  context: "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
  compact: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  scrub: ["ANTHROPIC_*", "CLAUDE_CODE_SUBAGENT_MODEL*", "CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_MAX_CONTEXT_TOKENS", "CLAUDE_CODE_AUTO_COMPACT_WINDOW"],
} as const;
export const TOML_PROFILE = {
  format: "toml",
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
  model_flag: "-m",
  effort: "model_reasoning_effort",
  catalog: "model_catalog_json",
  credential: "COVE_MODEL_API_KEY",
  scrub: ["OPENAI_API_KEY", "OPENAI_BASE_URL"],
} as const;
export type ModelProfile = typeof ENV_PROFILE | typeof TOML_PROFILE;
