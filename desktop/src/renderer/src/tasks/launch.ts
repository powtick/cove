import type { ModelPick } from "../data/model-menu";
import type { SessionConfigItem } from "../data/timeline";
import type { MenuGroup, NewAction, TaskAction } from "../shared";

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

/** The model an automation names; none: the one last used with its agent. */
export function modelOf({ service, config }: NewAction): ModelPick | undefined {
  const { model, effort = "" } = config;
  return model ? { service: service ?? null, model, effort } : undefined;
}

/**
 * An automation keeps the model it was saved with, also when no menu has it any more, until its device, its agent or
 * its model is changed here.
 */
export function keptModel(launch: TaskLaunch, action: NewAction, saved: TaskAction | undefined): TaskLaunch {
  if (saved?.kind !== "new" || saved.machine !== action.machine || saved.agent !== action.agent) return launch;
  const [was, now] = [modelOf(saved), modelOf(action)];
  if (!was || was.model !== now?.model || was.service !== now.service) return launch;
  if (launch.choice.model === was.model && launch.choice.service === was.service) return launch;
  const { effort: _effort, ...config } = launch.config;
  return { ...launch, choice: was, config: { ...config, model: was.model, ...(was.effort && { effort: was.effort }) } };
}
