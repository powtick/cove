// @ts-check
// The models each agent offers in the samples, with the thinking efforts each model takes (components §7
// 「模型 档位」) and what the agent picks by itself. In the App all of it comes from the agent's ABP config options;
// the desktop renderer and tests read this sample.
// An effort is the agent's own word (`low`, `xhigh`, Codex's `minimal`…), shown as it is in every language.

/** @typedef {{ name: string, label: string, efforts: string[], default_effort: string | null, image_input: boolean }} Model */

/**
 * By agent, in menu order. Each model with thinking options supplies its own default effort.
 * A model without efforts has no thinking choice. A terminal runs no model.
 * @type {Readonly<Record<string, readonly Model[]>>}
 */
const AGENT_MODELS = {
  claude: [
    { name: "opus-5.5", label: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "high", image_input: true },
    { name: "fable", label: "Fable", efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "high", image_input: true },
    { name: "sonnet-5.5", label: "Sonnet 5.5", efforts: ["low", "medium", "high", "xhigh", "max"], default_effort: "high", image_input: true },
    { name: "haiku-5.5", label: "Haiku 5.5", efforts: [], default_effort: null, image_input: true },
  ],
  codex: [
    { name: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: ["minimal", "low", "medium", "high", "xhigh"], default_effort: "medium", image_input: true },
    { name: "gpt-6.2-sol-mini", label: "GPT-6.2 Sol mini", efforts: ["minimal", "low", "medium", "high", "xhigh"], default_effort: "medium", image_input: true },
  ],
  agy: [
    { name: "gemini-3.5-pro", label: "Gemini 3.5 Pro", efforts: ["low", "high"], default_effort: "high", image_input: true },
    { name: "gemini-3.5-flash", label: "Gemini 3.5 Flash", efforts: [], default_effort: null, image_input: true },
  ],
};

/** @param {string} agent @returns {readonly Model[]} */
export function modelsOf(agent) {
  return AGENT_MODELS[agent] ?? [];
}
