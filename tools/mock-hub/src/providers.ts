import { createHmac, randomBytes } from "node:crypto";
import { isJsonObject } from "@agent-bridge/protocol";
import type { OpName, OpParams, OpResult, Provider, ProviderModel } from "@cove/backend/ops";
import { includesSecret, keyHint, PendingSwitchSchema, ReportedSwitchReason, type ServiceSwitchReceipt } from "@cove/backend/ops";
import { configure, openSecrets, validModel } from "../../../backend/src/hub/services/config.js";
import { modelIdentity } from "../../../backend/src/ops/model-identity.js";
import { type SealedSecret, SecretBox } from "../../../backend/src/platform/crypto.js";
import { MockError, paginate, toJson } from "./protocol.js";
import { type HubListeners, type MockSessionRecord, type MockState, nextId, nowIso } from "./state.js";

const box = new SecretBox(randomBytes(32), randomBytes);
const ledgerKey = randomBytes(32);
const credentials = new WeakMap<Provider, SealedSecret>();
export function registrationFingerprint(params: string): string {
  return createHmac("sha256", ledgerKey).update(params).digest("hex");
}

function getProvider(state: MockState, id: string): Provider {
  const provider = state.providers.get(id);
  if (!provider) throw new MockError(state.removedServices.has(id) ? "service_removed" : "not_found", "Provider unavailable");
  return provider;
}

export function mockModelMenu(state: MockState, p: OpParams<"model/menu">): OpResult<"model/menu"> {
  const provider = p.provider ? getProvider(state, p.provider) : undefined;
  const agent = state.devices.get(p.device)?.node?.agents.find((a) => a.agent === p.agent);
  if (!provider && !agent) throw new MockError("not_found", "Agent unavailable");
  if (provider && provider.agent !== p.agent) throw new MockError("service_not_for_agent", "Incompatible agent");
  const items = provider ? [...state.models.values()].filter((m) => m.provider === provider.id) : (agent?.models ?? []);
  return {
    provider: provider?.id ?? null,
    name: provider?.name ?? null,
    ...paginate(
      items.map(({ name, efforts, default_effort, image_input }) => ({ name, efforts, default_effort, image_input })),
      p.after,
      p.limit,
    ),
  };
}

export function mockProviderOps(state: MockState, listeners: HubListeners, op: OpName, raw: Record<string, unknown>): unknown {
  const changed = (provider: Provider) => listeners.onTopicChange("services", undefined, state.topicLog.append({ upserts: [provider] }, "services"));
  switch (op) {
    case "provider/list": {
      const p = raw as OpParams<typeof op>;
      return {
        ...paginate(
          [...state.providers.values()].filter((v) => !p.agent || v.agent === p.agent),
          p.after,
          p.limit,
        ),
        cursor: state.topicLog.cursor("services"),
      };
    }
    case "provider/create":
    case "provider/update": {
      const p = raw as OpParams<typeof op>;
      const old = "provider" in p ? getProvider(state, p.provider) : undefined;
      if (old && "version" in p && old.version !== p.version) throw new MockError("conflict", "Provider changed", { current: toJson(old) });
      const name = p.name ?? old!.name;
      const savedSecrets = old && openSecrets(box, old.id, credentials.get(old));
      if (savedSecrets && includesSecret(name, savedSecrets)) throw new MockError("invalid_secret", "Credential in a public field", { field: "api_key" });
      const agent = "agent" in p ? p.agent : old!.agent;
      if ([...state.providers.values()].some((v) => v.id !== old?.id && v.agent === agent && v.name === name)) throw new MockError("name_taken", "Provider name in use");
      const provider = old ?? { id: nextId(state, "0190a8v1"), name, agent, created_at: nowIso(state), version: 0, config_text: "" };
      if (!old || p.config_text !== undefined || p.api_key !== undefined) {
        const edited = configure(agent, p.config_text ?? provider.config_text, p.api_key, savedSecrets);
        if (!edited.ok) throw new MockError(edited.error, "Invalid provider configuration", edited.data);
        if (includesSecret([name, edited.value.config_text], edited.value.secrets)) throw new MockError("invalid_secret", "Credential in a public field", { field: "api_key" });
        provider.config_text = edited.value.config_text;
        const hint = keyHint(edited.value.credential);
        if (hint) provider.key_last4 = hint;
        else delete provider.key_last4;
        credentials.set(provider, box.seal(provider.id, JSON.stringify(edited.value.secrets)));
      }
      provider.name = name;
      provider.version++;
      state.providers.set(provider.id, provider);
      changed(provider);
      return { provider: { ...provider } };
    }
    case "provider/remove": {
      const p = raw as OpParams<typeof op>;
      const provider = getProvider(state, p.provider);
      credentials.delete(provider);
      state.providers.delete(p.provider);
      state.removedServices.add(p.provider);
      for (const model of state.models.values()) if (model.provider === p.provider) state.models.delete(model.id);
      listeners.onTopicChange("services", undefined, state.topicLog.append({ removes: [p.provider] }, "services"));
      return {};
    }
    case "model/create":
    case "model/update": {
      const p = raw as OpParams<typeof op>;
      const old = "model" in p ? state.models.get(p.model) : undefined;
      if ("model" in p && !old) throw new MockError("not_found", "Unknown model");
      if (old && "version" in p && old.version !== p.version) throw new MockError("conflict", "Model changed", { current: toJson(old) });
      const provider = getProvider(state, "provider" in p ? p.provider : old!.provider);
      const model: ProviderModel = {
        id: old?.id ?? nextId(state, "0190a8d1"),
        provider: provider.id,
        name: p.name ?? old!.name,
        context_window: p.context_window ?? old!.context_window,
        efforts: p.efforts ?? old!.efforts,
        default_effort: p.default_effort === undefined ? old!.default_effort : p.default_effort,
        image_input: p.image_input ?? old!.image_input,
        other: p.other ?? old?.other,
        version: (old?.version ?? 0) + 1,
      };
      if (!validModel(provider.agent, model) || includesSecret(model, openSecrets(box, provider.id, credentials.get(provider)) ?? {}))
        throw new MockError("invalid_params", "Invalid model configuration");
      if ([...state.models.values()].some((m) => m.id !== model.id && m.provider === provider.id && modelIdentity(m.name) === modelIdentity(model.name)))
        throw new MockError("name_taken", "Model already registered");
      state.models.set(model.id, model);
      changed(provider);
      return { model };
    }
    case "model/list": {
      const p = raw as OpParams<typeof op>;
      return paginate(
        [...state.models.values()].filter((m) => !p.provider || m.provider === p.provider),
        p.after,
        p.limit,
      );
    }
    case "model/menu":
      return mockModelMenu(state, raw as OpParams<typeof op>);
    case "model/remove": {
      const m = state.models.get(String(raw.model));
      if (!m) throw new MockError("not_found", "Unknown model");
      state.models.delete(m.id);
      changed(getProvider(state, m.provider));
      return {};
    }
  }
}

export function mockSelection(state: MockState, agent: string, provider: string | null, config?: { model?: string; effort?: string }, modelId?: string) {
  if (!provider) return { service: null };
  const row = getProvider(state, provider);
  if (row.agent !== agent) throw new MockError("service_not_for_agent", "Provider belongs to another agent");
  const model = modelId ? state.models.get(modelId) : [...state.models.values()].find((m) => m.provider === provider && (!config?.model || m.name === config.model));
  if (!model || model.provider !== provider) throw new MockError(modelId ? "service_removed" : "invalid_params", "Model unavailable");
  const effort = config?.effort ?? model.default_effort;
  if (effort && !model.efforts.includes(effort)) throw new MockError("invalid_params", "Unknown model effort");
  return { service: provider, model: model.name, model_id: model.id, ...(effort ? { effort } : {}) };
}

export function applyModel(rec: MockSessionRecord, selection: ReturnType<typeof mockSelection>): void {
  const stamp = rec.session.ext?._cove;
  const { service: _, model: __, effort: ___, ...keep } = isJsonObject(stamp) ? stamp : {};
  if (selection.service !== null) {
    rec.service = selection.service;
    rec.model_id = selection.model_id;
  } else {
    delete rec.service;
    delete rec.model_id;
  }
  rec.session.ext = {
    ...rec.session.ext,
    _cove: { ...keep, ...(selection.service ? { service: selection.service, model: selection.model, ...(selection.effort ? { effort: selection.effort } : {}) } : {}) },
  };
}

export function consumeSwitchForPrompt(state: MockState, rec: MockSessionRecord, input: string): ServiceSwitchReceipt | undefined {
  const pending = rec.pending_switch;
  if (!pending) return undefined;
  const modelId = rec.pending_model_id;
  delete rec.pending_switch;
  delete rec.pending_model_id;
  const base = { id: nextId(state), at: nowIso(state), input_id: input };
  let record: ServiceSwitchReceipt;
  try {
    const selected = mockSelection(state, rec.session.agent.id, pending.service, pending, modelId);
    applyModel(rec, selected);
    record = { ...base, target: selected.service ? PendingSwitchSchema.parse(selected) : pending, outcome: "switched" };
  } catch (error) {
    const ext = rec.session.ext?._cove;
    const restored = PendingSwitchSchema.parse({ ...(isJsonObject(ext) && ext), service: rec.service ?? null });
    record = { ...base, target: pending, outcome: "failed", reason: error instanceof MockError ? ReportedSwitchReason.parse(error.name) : "invalid_params", restored };
  }
  rec.switches ??= [];
  rec.switches.unshift(record);
  return record;
}
