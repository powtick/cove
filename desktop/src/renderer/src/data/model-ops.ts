// Public registrations are read separately from menus. Never pass the form or an exception to an action log.
import { type ProviderModel, type Provider as Registration, resolveAgentAlias } from "@cove/backend/ops";
import { agentOf } from "../../../shared/agents";
import type { ModelForm, Provider, ProviderForm } from "../shared";
import { call, PAGE_LIMIT, type Requester } from "./cove";
import { CoveError } from "./link";
import type { IdGenerator } from "./session-actions";

/** Samples have no versions. In the App a form always submits the version it opened with. */
export type ModelRow = Provider["models"][number] & { version?: number };
export type ProviderRow = Omit<Provider, "models"> & { version?: number; models: ModelRow[] };
export type Registrations = Readonly<Record<string, Registration>>;

export async function readModels(link: Requester, limit = PAGE_LIMIT): Promise<ProviderModel[]> {
  const models: ProviderModel[] = [];
  let after: string | undefined;
  do {
    const page = await call(link, "model/list", { limit, after });
    models.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return models;
}

export function providerRows(providers: Registrations, models: readonly ProviderModel[]): ProviderRow[] {
  const rows = new Map<string, ProviderRow>();
  for (const p of Object.values(providers)) {
    rows.set(p.id, {
      id: p.id,
      name: p.name,
      agent: agentOf(p.agent),
      config_text: p.config_text,
      version: p.version,
      ...(p.key_last4 ? { key_last4: p.key_last4 } : {}),
      models: [],
    });
  }
  for (const { provider, other, ...model } of models) {
    rows.get(provider)?.models.push({ ...model, ...(other ? { other } : {}) });
  }
  return [...rows.values()];
}

export type EditService =
  | { kind: "provider"; form: ProviderForm; editing: ProviderRow | null }
  | { kind: "model"; form: ModelForm; provider: string; editing: ModelRow | null }
  | { kind: "removeProvider"; id: string }
  | { kind: "removeModel"; provider: string; id: string };

export type ServiceError = "invalid_params" | "invalid_secret" | "name_taken" | "conflict" | "unavailable";

const DEFAULT_IDS: IdGenerator = { next: () => crypto.randomUUID() };

/** Only the operation result's name reaches the form. The hub owns parsing, credential retention and normalization. */
export async function editService(link: Requester | undefined, change: EditService, options: { ids?: IdGenerator } = {}): Promise<ServiceError | null> {
  if (!link) return "unavailable";
  const ids = options.ids ?? DEFAULT_IDS;
  try {
    switch (change.kind) {
      case "removeProvider":
        await call(link, "provider/remove", { provider: change.id });
        break;
      case "removeModel":
        await call(link, "model/remove", { model: change.id });
        break;
      case "provider": {
        const { editing, form } = change;
        const fields = { name: form.name.trim(), config_text: form.config, ...(form.key ? { api_key: form.key } : {}) };
        if (editing) {
          if (editing.version === undefined) return "conflict";
          await call(link, "provider/update", { ...fields, provider: editing.id, version: editing.version });
        } else {
          await call(link, "provider/create", { ...fields, agent: resolveAgentAlias(form.agent), request_id: ids.next() });
        }
        break;
      }
      case "model": {
        const { editing, form } = change;
        // Send an empty string too: omission on update would keep the previous native options.
        const fields = { name: form.name, context_window: Number(form.context), efforts: form.efforts, default_effort: form.effort, image_input: form.image, other: form.other };
        if (editing) {
          if (editing.version === undefined) return "conflict";
          await call(link, "model/update", { ...fields, model: editing.id, version: editing.version });
        } else {
          await call(link, "model/create", { ...fields, provider: change.provider, request_id: ids.next() });
        }
        break;
      }
    }
    return null;
  } catch (error) {
    return serviceError(error);
  }
}

function serviceError(error: unknown): ServiceError {
  if (!(error instanceof CoveError)) return "unavailable";
  switch (error.name) {
    case "invalid_params":
    case "invalid_secret":
    case "name_taken":
      return error.name;
    case "conflict":
    case "not_found":
    case "service_removed":
      return "conflict";
    default:
      return "unavailable";
  }
}
