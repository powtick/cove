import type { OpParams, OpResult, ProviderModel } from "../../ops/index.js";
import { includesSecret, keyHint } from "../../ops/model-config.js";
import type { SecretBox } from "../../platform/crypto.js";
import { SQL_STATE, type SqlRunner, sqlStateOf } from "../../platform/db.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { agentsOf } from "../db/repos/agents.js";
import { commitTx, type Handled, type HandlerDeps, jsonObject } from "../handlers/context.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { configure, openSecrets, validModel } from "./config.js";
import { getModel, listModels, removeModel, saveModel } from "./models-repo.js";
import { getPrivateProvider, getProvider, insertProvider, listProviders, providerView, removeProvider, updateProvider } from "./repo.js";

type Deps = Pick<HandlerDeps, "db" | "clock" | "newId" | "commit"> & { readonly secretBox: SecretBox };
type Reply<N extends keyof typeof import("../../ops/provider.js").PROVIDER_OPS> = Promise<Outcome<Handled<OpResult<N>>>>;

function page<T>(rows: T[], limit: number, id: (row: T) => string) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return rows.length > limit && last !== undefined ? { items, next: id(last) } : { items };
}

async function uniqueWrite<T>(work: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await work();
  } catch (error) {
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation) return refuse("name_taken");
    throw error;
  }
}

export async function providerList(deps: HandlerDeps, p: OpParams<"provider/list">): Reply<"provider/list"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const cursor = deps.cursor("services");
  const rows = await listProviders(deps.db, p.after, limit + 1, p.agent);
  return ok({ result: { ...page(rows, limit, (r) => r.id), cursor } });
}

export async function providerCreate(deps: Deps, p: OpParams<"provider/create">): Reply<"provider/create"> {
  const parsed = configure(p.agent, p.config_text, p.api_key);
  if (!parsed.ok) return parsed;
  const { config_text, secrets, credential } = parsed.value;
  if (includesSecret([p.name, config_text], secrets)) return refuse("invalid_secret", { field: "api_key" });
  const id = deps.newId();
  const sealed = { ...deps.secretBox.seal(id, JSON.stringify(secrets)), hint: keyHint(credential) };
  return uniqueWrite(async () => {
    const row = await commitTx(deps)((tx) => insertProvider(tx, { id, name: p.name, agent: p.agent, config_text, sealed }, deps.clock.now()));
    return ok({ result: { provider: providerView(row) }, effects: { services: [id] } });
  });
}

export async function providerUpdate(deps: Deps, p: OpParams<"provider/update">): Reply<"provider/update"> {
  return uniqueWrite(() =>
    commitTx(deps)(async (tx) => {
      const found = await getPrivateProvider(tx, p.provider, true);
      if (!found || found.row.removed_at !== null) return refuse("not_found");
      const previous = providerView(found.row);
      if (previous.version !== p.version) return refuse("conflict", { current: jsonObject(previous) });
      const existing = openSecrets(deps.secretBox, p.provider, found.sealed) ?? {};
      const edited = configure(previous.agent, p.config_text ?? previous.config_text, p.api_key, existing);
      if (!edited.ok) return edited;
      const { config_text, secrets, credential } = edited.value;
      const name = p.name ?? previous.name;
      if (includesSecret([name, config_text], existing) || includesSecret([name, config_text], secrets)) return refuse("invalid_secret", { field: "api_key" });
      const sealed = { ...deps.secretBox.seal(p.provider, JSON.stringify(secrets)), hint: keyHint(credential) };
      const row = await updateProvider(tx, { id: p.provider, name, config_text, sealed }, deps.clock.now());
      return ok({ result: { provider: providerView(row) }, effects: { services: [row.id] } });
    }),
  );
}

export async function providerRemove(deps: Deps, p: OpParams<"provider/remove">): Reply<"provider/remove"> {
  const removed = await commitTx(deps)((tx) => removeProvider(tx, p.provider, deps.clock.now()));
  return removed ? ok({ result: {}, effects: { services: [p.provider] } }) : refuse("not_found");
}

export async function modelList(deps: HandlerDeps, p: OpParams<"model/list">): Reply<"model/list"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  return ok({ result: page(await listModels(deps.db, p.provider, p.after, limit + 1), limit, (r) => r.id) });
}

type ModelWrite = OpParams<"model/create"> | OpParams<"model/update">;
function editedModel(old: ProviderModel, fields: Partial<OpParams<"model/update">>): ProviderModel {
  return {
    ...old,
    name: fields.name ?? old.name,
    context_window: fields.context_window ?? old.context_window,
    image_input: fields.image_input ?? old.image_input,
    efforts: fields.efforts ?? old.efforts,
    default_effort: fields.default_effort === undefined ? old.default_effort : fields.default_effort,
    other: fields.other ?? old.other,
  };
}

async function registrationFor(db: SqlRunner, params: ModelWrite, newId: () => string): Promise<Outcome<ProviderModel>> {
  if ("request_id" in params) {
    const { request_id: _, ...fields } = params;
    return ok({ ...fields, id: newId(), version: 1 });
  }
  const { model, version, ...fields } = params;
  const old = await getModel(db, model);
  if (!old) return refuse("not_found");
  return old.version === version ? ok(editedModel(old, fields)) : refuse("conflict", { current: jsonObject(old) });
}

async function putModel(deps: Deps, provider: string, params: ModelWrite): Reply<"model/create"> {
  return uniqueWrite(() =>
    commitTx(deps)(async (tx) => {
      const found = await getPrivateProvider(tx, provider, true);
      if (!found) return refuse("not_found");
      if (found.row.removed_at !== null) return refuse("service_removed");
      const candidate = await registrationFor(tx, params, deps.newId);
      if (!candidate.ok) return candidate;
      const registration = candidate.value;
      const secrets = openSecrets(deps.secretBox, provider, found.sealed);
      if (!secrets || !validModel(found.row.agent, registration) || includesSecret(registration, secrets)) return refuse("invalid_params");
      const model = await saveModel(tx, registration);
      return ok({ result: { model }, effects: { services: [provider] } });
    }),
  );
}

export function modelCreate(deps: Deps, params: OpParams<"model/create">): Reply<"model/create"> {
  return putModel(deps, params.provider, params);
}

export async function modelUpdate(deps: Deps, params: OpParams<"model/update">): Reply<"model/update"> {
  const found = await getModel(deps.db, params.model);
  return found ? putModel(deps, found.provider, params) : refuse("not_found");
}

export async function modelRemove(deps: Deps, p: OpParams<"model/remove">): Reply<"model/remove"> {
  const provider = await commitTx(deps)(async (tx) => {
    const old = await getModel(tx, p.model);
    if (!old || (await getProvider(tx, old.provider, true))?.removed_at !== null) return undefined;
    return removeModel(tx, p.model, deps.clock.now());
  });
  return provider ? ok({ result: {}, effects: { services: [provider] } }) : refuse("not_found");
}

export async function modelMenu(deps: HandlerDeps, p: OpParams<"model/menu">): Reply<"model/menu"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  if (!p.provider) {
    const agents = (await agentsOf(deps.db, [p.device])).get(p.device);
    const agent = agents?.find((a) => a.agent === p.agent);
    if (!agent) return refuse("not_found");
    const models = agent.models ?? [];
    const start = p.after === undefined ? 0 : models.findIndex((item) => item.name === p.after) + 1;
    // A cursor that vanished in a later probe must not repeat the first page.
    const rows = p.after !== undefined && !start ? [] : models.slice(start, start + limit + 1);
    return ok({ result: { provider: null, name: null, ...page(rows, limit, (m) => m.name) } });
  }
  const row = await getProvider(deps.db, p.provider);
  if (!row) return refuse("not_found");
  if (row.removed_at !== null) return refuse("service_removed");
  if (row.agent !== p.agent) return refuse("service_not_for_agent");
  const models = page(await listModels(deps.db, p.provider, p.after, limit + 1), limit, (m) => m.id);
  return ok({ result: { ...models, provider: row.id, name: row.name, items: models.items.map(({ name, efforts, default_effort, image_input }) => ({ name, efforts, default_effort, image_input })) } });
}
