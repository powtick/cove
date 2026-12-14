// Validation shared by both forms. Preview mode simulates the hub without retaining pasted credentials.
import { configureProvider, includesSecret, keyHint, ModelFields, ModelName, type ModelProfile, modelIdentity, nativeOptions, providerTable } from "@cove/backend/ops";
import type { ModelForm, Provider, ProviderForm } from "@design/fixtures/providers.js";
import { parse } from "smol-toml";

function parseToml(text: string): unknown {
  try {
    return parse(text);
  } catch {
    // Parser messages may contain credentials.
    return undefined;
  }
}

export function readConfig(profile: ModelProfile, form: ProviderForm, editing?: Provider | null) {
  const previous: Record<string, string> = {};
  if (editing) {
    const name = profile.format === "env" ? profile.credentials[0] : (providerTable(parseToml(editing.config_text))?.options.env_key ?? profile.credential);
    previous[name] = "…" + (editing.key_last4 ?? "");
  }
  const result = configureProvider(parseToml, profile, form.config, form.key || undefined, previous);
  if (!result.ok) return { ok: false, error: result.error } as const;
  const { config_text, secrets, credential } = result.value;
  if (includesSecret([form.name, config_text], secrets)) return { ok: false, error: "invalid_secret" } as const;
  return { ok: true, config: config_text, hint: keyHint(credential) } as const;
}

export function validOther(profile: ModelProfile | undefined, text: string) {
  return nativeOptions(parseToml, profile, text).ok;
}

export function modelCheck(form: ModelForm, provider: Provider | undefined, editing: string | null) {
  const name = form.name;
  const identity = modelIdentity(name);
  const nameBad = name !== "" && (!ModelName.safeParse(name).success || !!provider?.models.some((m) => m.id !== editing && modelIdentity(m.name) === identity));
  const context = form.context.trim();
  const contextBad = context !== "" && (!/^[1-9]\d*$/.test(context) || !ModelFields.shape.context_window.safeParse(Number(context)).success);
  const effortOk = form.efforts.length === 0 ? form.effort === null : form.effort !== null && form.efforts.includes(form.effort);
  return { nameBad, contextBad, ready: name !== "" && !nameBad && context !== "" && !contextBad && effortOk };
}
