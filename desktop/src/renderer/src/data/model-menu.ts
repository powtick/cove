// A menu is scoped to a device and an agent. Registration ids belong only to the drawer.
import { type Ext, isJsonObject } from "@agent-bridge/protocol";
import { COVE_EXT, type CoveSession, type MenuModel } from "@cove/backend/ops";
import { choiceIn } from "@design/fixtures/providers.js";
import type { MenuGroup } from "../shared";
import type { ModelEffort } from "./config-pills";
import { call, PAGE_LIMIT, type Requester } from "./cove";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import type { Registrations } from "./model-ops";
import { readyLinkFor, setSessionConfig } from "./session-actions";
import type { SessionConfigItem } from "./timeline";

export interface ModelPick {
  service: string | null;
  model: string;
  effort: string;
}

export interface ModelChange {
  readonly pending: NonNullable<CoveSession["pending_switch"]>;
  readonly model: string;
}

async function readGroup(link: Requester, device: string, agent: string, provider: string | undefined, limit: number): Promise<MenuGroup> {
  const params = { device, agent, provider, limit };
  const first = await call(link, "model/menu", params);
  if (first.provider !== (provider ?? null)) throw new CoveError("bad_response");
  const models: MenuModel[] = [...first.items];
  let after = first.next;
  while (after !== undefined) {
    const page = await call(link, "model/menu", { ...params, after });
    if (page.provider !== first.provider) throw new CoveError("bad_response");
    models.push(...page.items);
    after = page.next;
  }
  return { provider: first.provider, name: first.name, models };
}

export async function readMenu(link: Requester, device: string, agent: string, providers: Registrations, { limit = PAGE_LIMIT, signedOut = false }: { limit?: number; signedOut?: boolean }) {
  const ids = Object.values(providers)
    .filter((p) => p.agent === agent)
    .map((p) => p.id);
  // The order is registration order, independent of the order of replies.
  const groups = await Promise.all((signedOut ? ids : [undefined, ...ids]).map((id) => readGroup(link, device, agent, id, limit)));
  return groups.filter((g) => g.models.length);
}

/** Match subscription labels by raw value only. Another provider can offer the same id. */
export function modelLabels(config: readonly SessionConfigItem[]) {
  const choices = config.find((option) => option.category === "model")?.choices;
  const labels = new Map(choices?.map(({ value, label }) => [value, label]));
  return (service: string | null, name: string) => (service === null ? labels.get(name) || name : name);
}

/** When the device has not probed the subscription yet, use the live ABP choices it already gave us. */
export function withSubscription(groups: readonly MenuGroup[], current: ModelEffort, signedOut = false, cached?: readonly MenuModel[]): readonly MenuGroup[] {
  const providers = groups.filter((g) => g.provider !== null);
  if (signedOut) return providers;
  if (groups[0]?.provider === null && groups[0].models.length) return groups;
  const models = cached?.length
    ? [...cached]
    : current.models.map((m) => ({
        name: m.value,
        efforts: [...(m.efforts ?? current.effort?.choices.map((e) => e.value) ?? [])],
        default_effort: null,
        image_input: true,
      }));
  return models.length ? [{ provider: null, name: null, models }, ...providers] : providers;
}

export function menuItem(groups: readonly MenuGroup[], pick: ModelPick) {
  return groups.find((g) => g.provider === pick.service)?.models.find((m) => m.name === pick.model);
}

/** An expired login hides the subscription picker without changing the running model. */
export function sessionSupportsImages(groups: readonly MenuGroup[], choice: ModelPick, subscription?: readonly MenuModel[]) {
  const item = menuItem(groups, choice) ?? (choice.service === null ? subscription?.find((m) => m.name === choice.model) : undefined);
  return item?.image_input ?? true;
}

export function modelConfig(pick: ModelPick) {
  return { ...(pick.model ? { model: pick.model } : {}), ...(pick.model && pick.effort ? { effort: pick.effort } : {}) };
}

/** The same selection drives the label, the attachment format and the create request. */
export function launchSelection(preferred: ModelPick | undefined, values: Readonly<Record<string, string>>, groups: readonly MenuGroup[], failed = false) {
  const { image, ...choice } = choiceIn(failed ? [] : groups, preferred ?? {});
  const { model: _model, effort: _effort, ...other } = values;
  const config: Record<string, string> = { ...other, ...modelConfig(choice) };
  return { choice, image, values: config };
}

function modelStamp(ext: Ext | undefined) {
  const value = ext?.[COVE_EXT];
  return isJsonObject(value) ? value : {};
}

export function stampedModel(ext: Ext | undefined) {
  const { model } = modelStamp(ext);
  return typeof model === "string" ? model : undefined;
}

/** A pending selection takes precedence until the hub stamps the resumed session or rolls back. */
export function sessionSelection(session: CoveSession | undefined, current: ModelEffort): ModelPick {
  const pending = session?.pending_switch;
  if (pending) return { service: pending.service, model: pending.model ?? "", effort: pending.effort ?? "" };
  const stamp = modelStamp(session?.summary.ext);
  const service = session?.service ?? (typeof stamp.service === "string" ? stamp.service : null);
  if (service) return { service, model: stampedModel(session?.summary.ext) ?? "", effort: typeof stamp.effort === "string" ? stamp.effort : "" };
  return { service: null, model: current.model.value ?? "", effort: current.effort?.value ?? "" };
}

export async function applyModelPick(runtime: HubDataRuntime, key: string, current: ModelEffort, pick: ModelPick, deferred: boolean) {
  const { link, id: session } = readyLinkFor(runtime, key);
  const { service, model, effort } = pick;
  if (!deferred) {
    if (model !== current.model.value) await setSessionConfig(runtime, key, current.model.id, model);
    if (effort && current.effort) await setSessionConfig(runtime, key, current.effort.id, effort);
    return;
  }
  await call(link, "session/switch_service", { session, service, model, ...(effort ? { effort } : {}) });
}
