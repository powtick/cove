/** Native field examples for registration forms and the generated command reference. */
export const PROVIDER_EXAMPLES = {
  name: "DeepSeek",
  agent: "claude-code",
  env: [
    "export ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic",
    "export ANTHROPIC_AUTH_TOKEN=<your-deepseek-key>",
    "# CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1",
    "# ENABLE_TOOL_SEARCH=false",
    "# CLAUDE_CODE_DISABLE_ARTIFACT=1",
  ].join("\n"),
  toml: [
    'model_provider = "deepseek"',
    "[model_providers.deepseek]",
    'name = "DeepSeek"',
    'base_url = "https://api.deepseek.com/"',
    'wire_api = "responses"',
    'experimental_bearer_token = "<your-deepseek-key>"',
  ].join("\n"),
  api_key: "<your-deepseek-key>",
  model: { name: "deepseek-flash", context_window: 1048576, efforts: ["low", "high", "max"], default_effort: "high", image_input: true },
  env_other: "CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432",
  toml_other: 'model_verbosity = "low"',
} as const;
