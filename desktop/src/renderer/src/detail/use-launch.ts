import { useEffect } from "react";
import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { configPills, launchConfig } from "../data/config-pills";
import { refreshDomainHosts, useHostsState } from "../data/hosts";
import type { HubDataRuntime } from "../data/hub";
import { launchSelection, type ModelPick } from "../data/model-menu";
import { unscoped } from "../data/view";
import { useLastModel } from "../settings/last-model";
import { type Agent, hasModel } from "../shared";
import { useModelMenu } from "./use-model-menu";

/** The launch settings chosen so far, by option id, and the model; what is left out takes its default. */
export interface LaunchChoice {
  readonly values: Readonly<Record<string, string>>;
  readonly model?: ModelPick | undefined;
}

/** The menus an agent is launched from on a hub's device, and what a choice comes to in them. */
export function useLaunch(runtime: HubDataRuntime, machine: string, agent: Agent, { values: picked, model }: LaunchChoice) {
  const hubId = unscoped(machine)?.hub ?? "";
  const listed = useHostsState((s) => hubId in s.byHub);
  useEffect(() => {
    if (hubId && !listed) runDetached("hosts.list", refreshDomainHosts(runtime, hubId));
  }, [runtime, hubId, listed]);
  const id = agentIdOf(agent);
  const menu = useModelMenu(runtime, machine, hasModel(agent) ? id : undefined);
  const { config, values } = launchConfig(menu.config, picked);
  const pills = configPills(config, menu.config);
  const groups = menu.groupsFor(pills.model);
  const last = useLastModel(id);
  return { ...menu, groups, pills, ...launchSelection(model ?? last, values, groups, !!menu.retry) };
}
