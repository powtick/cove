// The session's settings as its box shows them (components §7 session config pill): the permission mode, and any
// other setting the agent reports with choices, at the lower left; the model and its thinking effort as one
// pill at the lower right. Pure: the session's ABP config comes in, with what its device launches the agent
// with (`bridge.lifecycle@1`) for the models to switch to when the session names none.

import type { ConfigOption } from "@agent-bridge/protocol";
import type { MenuModel } from "@cove/backend/ops";
import type { SessionConfigChoice, SessionConfigItem } from "./timeline";

/** Launch menus and live session settings are both ABP config options. */
export function configItemOf(opt: ConfigOption): SessionConfigItem {
  return {
    id: opt.id,
    category: opt.category,
    label: opt.label,
    ...(opt.value === undefined ? {} : { value: opt.value }),
    settable: opt.settable,
    choices: (opt.choices ?? []).map((c) => ({ value: c.value, ...(c.full_access ? { fullAccess: true } : {}), ...(c.label === undefined ? {} : { label: c.label }) })),
  };
}

/** Only offer levels applicable to that model. The host controls which models can be launched. */
export function withModelEfforts(launch: readonly SessionConfigItem[], models: readonly MenuModel[] | undefined): readonly SessionConfigItem[] {
  if (!models?.length) return launch;
  const levels = new Map(models.map((m) => [m.name, m.efforts]));
  const canChoose = launch.some((o) => o.category === "effort" && o.settable);
  return launch.map((option) => {
    if (option.category !== "model") return option;
    const listed = option.choices.length ? option.choices : models.map((m) => ({ value: m.name }));
    const choices = listed.map((c) => {
      const efforts = canChoose ? levels.get(c.value) : undefined;
      return efforts ? { ...c, efforts } : c;
    });
    return { ...option, choices };
  });
}

export interface ModelEffort {
  /** The model the agent runs now: its label is the choice's, else the agent's own id for it. */
  readonly model: { readonly id: string; readonly value: string | undefined; readonly label: string | undefined };
  /** The models to switch to, the current one among them; none when the model cannot be changed now. */
  readonly models: readonly SessionConfigChoice[];
  /** The effort as the agent writes it (`high`), with the levels the current model takes; none when it takes none. */
  readonly effort: { readonly id: string; readonly value: string | undefined; readonly choices: readonly SessionConfigChoice[] } | undefined;
}

export interface ConfigPills {
  /** The permission mode first (the option ABP names `mode`), then the others the agent reports with choices. */
  readonly left: readonly SessionConfigItem[];
  readonly model: ModelEffort;
}

const PERMISSION_MODE = "mode";

/** `choices` with `value` first when they lack it (the agent confirmed a model it does not list). */
function including(choices: readonly SessionConfigChoice[], value: string): SessionConfigChoice[] {
  return choices.some((c) => c.value === value) ? [...choices] : [{ value }, ...choices];
}

function modelEffortOf(config: readonly SessionConfigItem[], launch: readonly SessionConfigItem[]): ModelEffort {
  const current = config.find((o) => o.category === "model");
  const fallback = launch.find((o) => o.category === "model");
  const model = current ?? fallback;
  const effort = config.find((o) => o.category === "effort");
  const offered = current?.choices.length ? current.choices : (fallback?.choices ?? []);
  const value = current?.value;
  const label = value ? (offered.find((c) => c.value === value)?.label ?? value) : undefined;
  return {
    model: { id: model?.id ?? "model", value, label },
    models: model?.settable ? (value ? including(offered, value) : offered) : [],
    effort: effort && (effort.value || effort.choices.length) ? { id: effort.id, value: effort.value, choices: effort.settable ? effort.choices : [] } : undefined,
  };
}

export function configPills(config: readonly SessionConfigItem[], launch: readonly SessionConfigItem[] = []): ConfigPills {
  const left = config
    .filter((o) => o.category !== "model" && o.category !== "effort" && o.settable && o.choices.length > 0)
    .sort((a, b) => Number(b.id === PERMISSION_MODE) - Number(a.id === PERMISSION_MODE));
  return { left, model: modelEffortOf(config, launch) };
}

/** What was picked on the new-session page for one device and agent (`key`). */
export interface LaunchPicks {
  readonly key: string;
  readonly values: Readonly<Record<string, string>>;
}

/** Permission and other device-specific picks reset when the target changes. */
export const picksAt = (picks: LaunchPicks, key: string): LaunchPicks => (picks.key === key ? picks : { key, values: {} });

/** One setting picked. */
export const pick = (picks: LaunchPicks, option: string, value: string): LaunchPicks => ({ ...picks, values: { ...picks.values, [option]: value } });

function launchValue(option: SessionConfigItem, picked: string | undefined) {
  if (option.settable && picked && option.choices.some((c) => c.value === picked)) return { value: picked, send: picked };
  // The hub resolves the current full-access choice at creation unless the person chose a mode.
  if (option.id === PERMISSION_MODE) return { value: option.choices.find((c) => c.fullAccess)?.value ?? option.value };
  return { value: option.value, send: option.settable ? option.value : undefined };
}

/** Keep the agent settings separate from any model in the provider menu. */
export function launchConfig(launch: readonly SessionConfigItem[], picks: Readonly<Record<string, string>>): { config: SessionConfigItem[]; values: Record<string, string> } {
  const values: Record<string, string> = {};
  const config = launch.map((option) => {
    const picked = picks[option.id];
    if (option.category === "model" || option.category === "effort") {
      const { value: _value, ...rest } = option;
      return rest;
    }
    const { value, send } = launchValue(option, picked);
    if (send !== undefined) values[option.id] = send;
    return value === undefined ? option : { ...option, value };
  });
  return { config, values };
}
