import { modelProfile, resolveAgentAlias } from "@cove/backend/ops";
import { useMemo } from "react";
import { useStore as useZustand } from "zustand";
import { NO_HUB } from "../data/hub";
import { live } from "../data/live";
import { type EditService, editService, providerRows, readModels, type ServiceError } from "../data/model-ops";
import { useServiceRead } from "../data/use-service-read";
import { useSettings } from "../settings/store";
import { type Agent, type ModelForm, type Provider, type ProviderForm, providersIn, readConfig, UI_AGENTS, withModel, withoutModel, withoutProvider, withProvider } from "../shared";
import { recordAction } from "../store";
import { patchData } from "./store";

/*
 * The hub's model services in the sample (modules §4“Model Services”): each change is one `provider/*` or `model/*`
 * (recorded, the pasted config never in it) and lands in the settings sample's `domains.<id>.providers`, where the
 * page and every model menu read it. Which agents take third-party models, and in which format, is the agent table's.
 */

/** The agent table's registration for an agent (`ops/` `modelProfile`); none: it only runs its subscription. */
export const profileOf = (agent: string) => modelProfile(resolveAgentAlias(agent));

/** The agents a provider can be registered for, in the agent table's order. */
export const PROVIDER_AGENTS = UI_AGENTS.filter((a) => profileOf(a) !== undefined);

function put(domain: string, providers: Provider[]) {
  const domains = useSettings.getState().data.domains as Record<string, Record<string, unknown>>;
  patchData({ domains: { ...domains, [domain]: { ...domains[domain], providers } } });
}

/** Adds or changes a provider as the hub read its form: an error leaves everything as it was and says why. */
function saveProvider(domain: string, form: ProviderForm, editing: Provider | null): "invalid_params" | "invalid_secret" | null {
  const reader = profileOf(form.agent);
  if (!reader) return "invalid_params";
  const read = readConfig(reader, form, editing);
  if (!read.ok) return read.error;
  const before = providersIn(useSettings.getState().data, domain);
  const after = withProvider(before, form, read, editing?.id ?? null);
  const id = editing?.id ?? after.at(-1)?.id;
  recordAction({ action: editing ? "provider/update" : "provider/create", domain, ...(id ? { provider: id } : {}), agent: form.agent as Agent, name: form.name.trim() });
  put(domain, after);
  return null;
}

function removeProvider(domain: string, id: string) {
  recordAction({ action: "provider/remove", domain, provider: id });
  put(domain, withoutProvider(providersIn(useSettings.getState().data, domain), id));
}

/** Adds a model last under its provider, or changes one in place. */
function saveModel(domain: string, provider: string, form: ModelForm, editing: string | null) {
  const before = providersIn(useSettings.getState().data, domain);
  const after = withModel(before, provider, form, editing);
  const id = editing ?? after.find((p) => p.id === provider)?.models.at(-1)?.id;
  recordAction({ action: editing ? "model/update" : "model/create", domain, provider, ...(id ? { model: id } : {}), name: form.name.trim() });
  put(domain, after);
}

function removeModel(domain: string, provider: string, id: string) {
  recordAction({ action: "model/remove", domain, provider, model: id });
  put(domain, withoutModel(providersIn(useSettings.getState().data, domain), id));
}

/** Model mutations also change the provider snapshot, including edits from another client. */
export function useRegistrationRows(domain: string) {
  const sample = useSettings((s) => s.data);
  const providers = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.data.providers);
  const ready = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.synced.services === "live" && s.domains[domain]?.ready);
  const read = useMemo(() => {
    const link = live?.link(domain);
    if (!link || !ready || !providers) return;
    return async () => providerRows(providers, await readModels(link));
  }, [domain, ready, providers]);
  const list = useServiceRead(domain, read);
  return {
    providers: live ? (list.value ?? []) : providersIn(sample, domain),
    disabled: !!live && !list.ready,
    retry: list.retry,
  };
}

export function useProviderCount(domain: string) {
  const data = useSettings((s) => s.data);
  const registrations = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.data.providers);
  return live ? Object.keys(registrations ?? {}).length : providersIn(data, domain).length;
}

export async function submitService(domain: string, change: EditService): Promise<ServiceError | null> {
  if (live) return editService(live.link(domain), change);
  switch (change.kind) {
    case "provider":
      return saveProvider(domain, change.form, change.editing);
    case "model":
      saveModel(domain, change.provider, change.form, change.editing?.id ?? null);
      break;
    case "removeProvider":
      removeProvider(domain, change.id);
      break;
    case "removeModel":
      removeModel(domain, change.provider, change.id);
      break;
  }
  return null;
}
