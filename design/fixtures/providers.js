// @ts-check
// Third-party models, registered in two layers (design/modules.md §4 “Model Services”): a provider belongs to one agent and
// holds what no model needs on its own (the endpoint and the key, in the agent's native format), and its models are
// registered under it one by one. The model menu (components §7) lists the agent's subscription first, then one group
// per provider. The desktop renderer and tests use the samples in `settings.json` at `domains.<id>.providers`.
// The hub manages providers and models (`provider/*`, `model/*`, `model/menu`) and reads the pasted config.
// The desktop sample simulates that response with `readConfig` in `desktop/src/shared/model-forms.ts`.
//
// Which agents take third-party models, in which format and with which efforts is the agent table's (`ops/`
// `modelProfile`); the callers pass it in, so no rule here branches on an agent's name.

import { modelsOf } from "./models.js";

/**
 * @typedef {{ id: string, name: string, context_window: number, efforts: string[], default_effort: string | null, image_input: boolean, other?: string }} ProviderModel
 * @typedef {{ id: string, name: string, agent: string, config_text: string, key_last4?: string, models: ProviderModel[] }} Provider
 * @typedef {{ name: string, efforts: string[], default_effort: string | null, image_input: boolean }} MenuModel
 * @typedef {{ provider: string | null, name: string | null, models: MenuModel[] }} MenuGroup one group of the model menu: the subscription (`provider` null) or a provider
 * @typedef {{ service: string | null, model: string, effort: string, image: boolean }} Choice what a composer runs: the provider (null: the subscription), the model, its effort
 * @typedef {{ agent: string, name: string, config: string, key: string }} ProviderForm
 * @typedef {{ name: string, context: string, efforts: string[], effort: string | null, image: boolean, other: string }} ModelForm
 */

/** A domain's providers, in the order they were registered. @param {any} data the settings sample @param {string} domain @returns {Provider[]} */
export function providersIn(data, domain) {
  return data?.domains?.[domain]?.providers ?? [];
}

/** Only the hub menu fields travel to a picker. @param {MenuModel} m @returns {MenuModel} */
const menuItem = ({ name, efforts, default_effort, image_input }) => ({ name, efforts, default_effort, image_input });

/** @param {string} agent @param {readonly Provider[]} providers @returns {MenuGroup[]} */
export function menuOf(agent, providers) {
  const own = { provider: null, name: null, models: modelsOf(agent).map(menuItem) };
  return [
    own,
    ...providers
      .filter((p) => p.agent === agent && p.models.length)
      .map((p) => ({
        provider: p.id,
        name: p.name,
        models: p.models.map(menuItem),
      })),
  ];
}

/** @param {any} data @param {string|null|undefined} domain @param {string} machine @param {string} agent */
export function deviceMenu(data, domain, machine, agent) {
  const signedOut = data?.machines?.[machine]?.agents.find((/** @type {any} */ a) => a.agent === agent)?.logged_in === false;
  return menuOf(agent, domain ? providersIn(data, domain) : []).filter((g) => g.models.length && (g.provider !== null || !signedOut));
}

/** The fields a create action or a scheduled task keeps. @param {{service:string|null, model:string, effort:string}} pick */
export function modelFields({ service, model, effort }) {
  return model ? { ...(service ? { service } : {}), model, ...(effort ? { effort } : {}) } : {};
}

/** @param {{agent:string, service?:string, model?:string, effort?:string}} action */
export function taskModelLabel(action) {
  return action.model ? [modelLabel(action.agent, action.service ?? null, action.model), action.effort].filter(Boolean).join(" ") : "";
}

/** Sample subscriptions supply display labels separately from their raw names. @param {string} agent @param {string|null} service @param {string} name */
export function modelLabel(agent, service, name) {
  return service === null ? (modelsOf(agent).find((m) => m.name === name)?.label ?? name) : name;
}

/**
 * A missing selection resolves to the first available model. Provider and native name are a pair.
 * @param {readonly MenuGroup[]} groups @param {{ service?: string | null | undefined, model?: string | undefined, effort?: string | undefined }} pick
 * @returns {Choice}
 */
export function choiceIn(groups, pick) {
  const service = pick.service ?? null;
  const selected = groups.find((g) => g.provider === service)?.models.find((m) => m.name === pick.model);
  const first = groups.find((g) => g.models.length);
  const model = selected ?? first?.models[0];
  if (!model) return { service: null, model: "", effort: "", image: true };
  const effort = selected && pick.effort && model.efforts.includes(pick.effort) ? pick.effort : (model.default_effort ?? model.efforts[0] ?? "");
  return { service: selected ? service : (first?.provider ?? null), model: model.name, effort, image: model.image_input };
}

/**
 * The files a box sends with a model that cannot see images: every image goes as a plain file (components §7 “Attachments”),
 * drawn as a file block; with one that can, as they were picked. @template {{ image?: boolean, asFile?: boolean }} F
 * @param {readonly F[]} files @param {boolean} seesImages @returns {F[]}
 */
export function forModel(files, seesImages) {
  return seesImages ? [...files] : files.map((f) => (f.image ? { ...f, asFile: true } : f));
}

/**
 * What a message keeps of its files once sent: an image that went as a plain file is a file in it (the hub got an
 * attachment, not an image). @template {{ image?: boolean, asFile?: boolean }} F @param {readonly F[]} files
 * @returns {Omit<F, "asFile">[]}
 */
export function asSent(files) {
  return files.map(({ asFile, ...f }) => (asFile ? { ...f, image: false } : f));
}

// ---------------------------------------------------------------- the forms

/** @param {string} agent @returns {ProviderForm} */
export const blankProvider = (agent) => ({ agent, name: "", config: "", key: "" });

/** A registered provider as its form: the config as stored (its key taken out), the key empty (kept unless typed). @param {Provider} p @returns {ProviderForm} */
export const providerForm = (p) => ({ agent: p.agent, name: p.name, config: p.config_text, key: "" });

/** @returns {ModelForm} */
export const blankModel = () => ({ name: "", context: "", efforts: [], effort: null, image: false, other: "" });

/** @param {ProviderModel} m @returns {ModelForm} */
export const modelForm = (m) => ({ name: m.name, context: String(m.context_window), efforts: [...m.efforts], effort: m.default_effort, image: m.image_input, other: m.other ?? "" });

/**
 * One effort picked or dropped, the list kept in the agent's own order; the default stays while it is picked, else it
 * is the first picked (none with none picked). @param {ModelForm} form @param {string} effort @param {readonly string[]} order the agent's efforts
 * @returns {ModelForm}
 */
export function toggleEffort(form, effort, order) {
  const on = form.efforts.includes(effort) ? form.efforts.filter((e) => e !== effort) : [...form.efforts, effort];
  const efforts = order.filter((e) => on.includes(e));
  const kept = form.effort !== null && efforts.includes(form.effort);
  return { ...form, efforts, effort: kept ? form.effort : (efforts[0] ?? null) };
}

/**
 * Whether a provider's form can be sent: a name and a config; a name another provider of the same agent has is
 * marked (the hub would answer `name_taken`). @param {ProviderForm} form @param {readonly Provider[]} providers @param {string | null} editing its id
 */
export function providerCheck(form, providers, editing) {
  const name = form.name.trim();
  const nameTaken = name !== "" && providers.some((p) => p.id !== editing && p.agent === form.agent && p.name === name);
  return { nameTaken, ready: name !== "" && form.config.trim() !== "" && !nameTaken };
}

/** A fresh id that no provider or model of the domain has: `p1`, `m3`. @param {readonly Provider[]} providers @param {"p" | "m"} prefix */
function freshId(providers, prefix) {
  const taken = new Set(providers.flatMap((p) => [p.id, ...p.models.map((m) => m.id)]));
  let n = 1;
  while (taken.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

/**
 * The providers with one added or changed from its form, as the hub read it: a new one goes last with no models.
 * @param {readonly Provider[]} providers @param {ProviderForm} form @param {{ config: string, hint: string | null }} read @param {string | null} editing
 * @returns {Provider[]}
 */
export function withProvider(providers, form, read, editing) {
  const tail = read.hint;
  if (editing === null) {
    const added = { id: freshId(providers, "p"), name: form.name.trim(), agent: form.agent, config_text: read.config, ...(tail ? { key_last4: tail } : {}), models: [] };
    return [...providers, added];
  }
  return providers.map((p) => {
    if (p.id !== editing) return p;
    const { key_last4: _old, ...rest } = p;
    return { ...rest, name: form.name.trim(), config_text: read.config, ...(tail ? { key_last4: tail } : {}) };
  });
}

/**
 * The providers with a model added under `provider` (last) or changed in place. @param {readonly Provider[]} providers
 * @param {string} provider @param {ModelForm} form @param {string | null} editing @returns {Provider[]}
 */
export function withModel(providers, provider, form, editing) {
  const fields = {
    name: form.name.trim(),
    context_window: Number(form.context.trim()),
    efforts: [...form.efforts],
    default_effort: form.effort,
    image_input: form.image,
    ...(form.other.trim() ? { other: form.other.trim() } : {}),
  };
  return providers.map((p) => {
    if (p.id !== provider) return p;
    if (editing === null) return { ...p, models: [...p.models, { id: freshId(providers, "m"), ...fields }] };
    return { ...p, models: p.models.map((m) => (m.id === editing ? { id: m.id, ...fields } : m)) };
  });
}

/** Without a provider (its models and key go with it). @param {readonly Provider[]} providers @param {string} id */
export const withoutProvider = (providers, id) => providers.filter((p) => p.id !== id);

/** Without one model. @param {readonly Provider[]} providers @param {string} id */
export const withoutModel = (providers, id) => providers.map((p) => (p.models.some((m) => m.id === id) ? { ...p, models: p.models.filter((m) => m.id !== id) } : p));
