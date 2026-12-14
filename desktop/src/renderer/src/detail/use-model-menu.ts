import { useMemo, useState } from "react";
import { useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { recordWriteFailure } from "../data/actions";
import { configPills } from "../data/config-pills";
import { useLaunchOptions } from "../data/hosts";
import { type HubDataRuntime, NO_HUB } from "../data/hub";
import { live } from "../data/live";
import { applyModelPick, type ModelPick, modelLabels, readMenu, sessionSelection, sessionSupportsImages, withSubscription } from "../data/model-menu";
import { useOpsState } from "../data/ops-state";
import { useSessionFeed } from "../data/page";
import type { SessionConfigItem } from "../data/timeline";
import { useServiceRead } from "../data/use-service-read";
import { unscoped } from "../data/view";
import { rememberModel } from "../settings/last-model";
import { hasModel, type Session } from "../shared";

/** Never render another device's menu, or let a late response replace a more recent selection. */
export function useModelMenu(runtime: HubDataRuntime | null, machine: string, agent: string | undefined) {
  const location = unscoped(machine);
  const hub = location?.hub;
  const device = location?.id;
  const options = useLaunchOptions(runtime, machine, agent);
  const { record } = options;
  const signedOut = record?.login.state === "required" || record?.login.state === "expired";
  const providers = useZustand(runtime?.store ?? NO_HUB, (s) => (hub ? s.domains[hub]?.data.providers : undefined));
  const online = useZustand(runtime?.store ?? NO_HUB, (s) => (hub ? s.domains[hub]?.ready && s.domains[hub]?.synced.services === "live" : false));
  const read = useMemo(() => {
    const link = hub && runtime?.link(hub);
    if (!online || !link || !device || !agent || !providers || record?.installed === false) return;
    return () => readMenu(link, device, agent, providers, { signedOut });
  }, [online, runtime, hub, device, agent, providers, record, signedOut]);
  const menu = useServiceRead(`${machine}\n${agent}`, read);
  return {
    ...options,
    label: modelLabels(options.config),
    online: !!online && (menu.ready || !!menu.retry),
    retry: menu.retry,
    groupsFor: (model: ReturnType<typeof configPills>["model"]) => withSubscription(menu.value ?? [], model, signedOut, record?.models),
    remember: (choice: ModelPick) => {
      if (agent) rememberModel(agent, choice);
    },
  };
}

/** Subscription settings are live ABP options. All provider transitions wait for the next prompt. */
export function useSessionModels(session: Session, config: readonly SessionConfigItem[] | undefined) {
  const location = unscoped(session.id);
  const row = useZustand(live?.store ?? NO_HUB, (s) => (location ? s.domains[location.hub]?.data.sessions[location.id] : undefined));
  const agent = useSessionFeed(session).snapshot?.session.agent.id ?? row?.summary.agent.id;
  const menu = useModelMenu(live, session.machine, hasModel(session.agent) ? agent : undefined);
  const { model, left } = configPills(config ?? [], menu.config);
  const groups = menu.groupsFor(model);
  const current = sessionSelection(row, model);
  const [writing, setWriting] = useState<ModelPick | null>(null);
  const choice = writing ?? current;
  const choose = (next: ModelPick) => {
    if (!live || !location || writing || !menu.online) return;
    menu.remember(next);
    if (next.service === current.service && next.model === current.model && next.effort === current.effort) return;
    const deferred = !!(next.service || current.service || row?.pending_switch);
    useOpsState.getState().clearError(session.id);
    setWriting(next);
    runDetached(
      "models.choose",
      applyModelPick(live, session.id, model, next, deferred)
        .catch((error: unknown) => {
          recordWriteFailure(session.id, { hubId: location.hub, op: deferred ? "session/switch_service" : "session/set_config", error });
        })
        .finally(() => setWriting(null)),
    );
  };
  const display = (m: ModelPick) => [menu.label(m.service, m.model), m.effort].filter(Boolean).join(" ");
  const change = row?.pending_switch ? { pending: row.pending_switch, model: display(current) } : undefined;
  return { ...menu, change, groups, left, choice, choose, saving: !!writing, image: sessionSupportsImages(groups, choice, menu.record?.models) };
}
