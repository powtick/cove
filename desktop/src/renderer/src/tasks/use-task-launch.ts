import { agentIdOf } from "../../../shared/agents";
import type { HubDataRuntime } from "../data/hub";
import { live } from "../data/live";
import type { ModelPick } from "../data/model-menu";
import { sampleLaunchMode, sampleModes } from "../data/sample-modes";
import type { SessionConfigItem } from "../data/timeline";
import { useLaunch } from "../detail/use-launch";
import { useT } from "../i18n";
import { useLastModel } from "../settings/last-model";
import { useSettings } from "../settings/store";
import { choiceIn, deviceMenu, hasModel, type MenuGroup, modelLabel, type NewAction } from "../shared";
import { useStore } from "../store";

/** What the session a run opens is launched with: the menus to choose from, and what is saved. */
export interface TaskLaunch {
  /** The menus are here. Until then what is saved stays as it is. */
  readonly ready: boolean;
  /** Reads the menus again, after they could not be. */
  readonly retry?: (() => void) | undefined;
  /** The permission mode and what else the agent offers, each with its value. */
  readonly left: readonly SessionConfigItem[];
  readonly groups: readonly MenuGroup[];
  readonly choice: ModelPick;
  readonly label: (service: string | null, name: string) => string;
  /** The model sees images: they go as images, not as files. */
  readonly image: boolean;
  readonly config: Readonly<Record<string, string>>;
}

export const useTaskLaunch: (action: NewAction) => TaskLaunch = live ? hubLaunch(live) : useSampleLaunch;

/** The model an automation names; none: the one last used with its agent. */
function modelOf({ service, config }: NewAction): ModelPick | undefined {
  const { model, effort = "" } = config;
  return model ? { service: service ?? null, model, effort } : undefined;
}

function hubLaunch(runtime: HubDataRuntime): (action: NewAction) => TaskLaunch {
  return (action) => {
    const { online, retry, pills, groups, choice, label, image, values } = useLaunch(runtime, action.machine, action.agent, { values: action.config, model: modelOf(action) });
    return { ready: !hasModel(action.agent) || online, retry, left: pills.left, groups, choice, label, image, config: values };
  };
}

function useSampleLaunch(action: NewAction): TaskLaunch {
  const t = useT();
  const data = useSettings((s) => s.data);
  const domain = useStore((s) => s.snap.machines.find((m) => m.id === action.machine)?.domain);
  const { agent, machine } = action;
  const last = useLastModel(agentIdOf(agent));
  const groups = hasModel(agent) ? deviceMenu(data, domain, machine, agent) : [];
  const { image, ...choice } = choiceIn(groups, modelOf(action) ?? last ?? {});
  const mode = action.config.mode ?? sampleLaunchMode(agent);
  const choices = sampleModes(agent).map(({ value, label }) => ({ value, label }));
  return {
    ready: true,
    left: hasModel(agent) ? [{ id: "mode", category: "mode", label: t("detail.mode"), settable: true, value: mode, choices }] : [],
    groups,
    choice,
    label: (service, name) => modelLabel(agent, service, name),
    image,
    config: hasModel(agent) ? { mode, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) } : {},
  };
}
