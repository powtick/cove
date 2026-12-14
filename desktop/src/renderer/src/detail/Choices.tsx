import { Brain, ChevronDown, type LucideIcon, ShieldCheck } from "lucide-react";
import { createContext, Fragment, type ReactNode, type RefObject, useContext } from "react";
import { create } from "zustand";
import { agentIdOf } from "../../../shared/agents";
import type { ModelPick } from "../data/model-menu";
import { sampleLaunchMode, sampleModeLabel, sampleModes } from "../data/sample-modes";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { rememberModel, useLastModel } from "../settings/last-model";
import { useSettings } from "../settings/store";
import { type Agent, choiceIn, deviceMenu, type MenuGroup as Group, modelLabel } from "../shared";
import { useStore } from "../store";
import { DropMenu, MenuGroup, MenuItem, MenuSeparator, SubMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";

/**
 * A composer's choices: the provider (null: the agent's subscription), the model and its thinking effort (none when
 * the model takes none), the permission mode.
 */
interface Choice extends ModelPick {
  mode: string;
}

/**
 * What was picked in each composer while the app runs (preview mode): a session's id, or `new` for the
 * new-session page. Only what was picked is kept; the rest comes from the agent and the settings.
 */
const usePicks = create<{ picks: Record<string, Partial<Choice>>; pick: (key: string, next: Partial<Choice>) => void }>()((set) => ({
  picks: {},
  pick: (key, next) => set((s) => ({ picks: { ...s.picks, [key]: { ...s.picks[key], ...next } } })),
}));

/** Carry only the choices of the agent just launched, then give the next session a fresh start. */
export function carryChoices(from: string, to: string, agent: Agent, choice: ReturnType<typeof choiceIn>) {
  const { picks, pick } = usePicks.getState();
  pick(to, { ...choice, mode: picks[from]?.mode ?? sampleLaunchMode(agent) });
  forgetChoices(from);
}

export function forgetChoices(key: string) {
  usePicks.setState((s) => {
    const { [key]: _picked, ...picks } = s.picks;
    return { picks };
  });
}

/** What a composer's model is, made right for its menu, and the menu: whether it sees images decides how images go (components §7“Attachments”). */
export function useModel(choiceKey: string, agent: Agent, domain: string | null | undefined, machine: string) {
  const data = useSettings((s) => s.data);
  const picked = usePicks((s) => s.picks[choiceKey]);
  const groups = deviceMenu(data, domain, machine, agent);
  const preferred = useLastModel(agentIdOf(agent));
  const choice = choiceIn(groups, (choiceKey === "new" ? preferred : picked) ?? {});
  return { groups, choice };
}

/** One option in the box's bottom row: a small icon (or an agent's logo), what is chosen, a chevron; it opens a menu. */
export function Pill({ icon, lead, children, wrap }: { icon?: LucideIcon; lead?: ReactNode; children: ReactNode; wrap?: boolean }) {
  return (
    <span className="flex min-h-hit items-center gap-tight rounded-pill px-1 text-small text-text2 hover:bg-fill hover:text-text">
      {icon ? <Icon icon={icon} className="size-icon-sm" /> : lead}
      <span className={wrap ? "min-w-0 wrap-anywhere" : "whitespace-nowrap"}>{children}</span>
      <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
    </span>
  );
}

/** Only the two triggers in this composer's row can handle an interactive command. */
type Trigger = RefObject<HTMLButtonElement | null>;
export const CommandMenus = createContext<{ model: Trigger; permissions: Trigger } | null>(null);

/** The permission mode, at the box's lower left next to ＋ (components §7). */
export function ModePill({ choiceKey, mode, agent }: { choiceKey: string; agent: Agent; mode?: string | undefined }) {
  const t = useT();
  const menus = useContext(CommandMenus);
  const start = mode ?? (choiceKey === "new" ? sampleLaunchMode(agent) : "ask");
  const current = usePicks((s) => s.picks[choiceKey]?.mode) ?? start;
  const pick = usePicks((s) => s.pick);
  return (
    <DropMenu
      triggerRef={menus?.permissions}
      label={t("detail.mode")}
      className="rounded-pill"
      trigger={<Pill icon={ShieldCheck}>{sampleModeLabel(agent, current)}</Pill>}
      menu={sampleModes(agent).map((m) => (
        <MenuItem key={m.value} checked={current === m.value} onClick={() => pick(choiceKey, { mode: m.value })}>
          {m.label}
        </MenuItem>
      ))}
    />
  );
}

/**
 * The model and its thinking effort as one option at the box's lower right, before send: “Opus 5.5 medium”,
 * “deepseek-flash high”, the model's own name (never its provider's) and the effort as the agent writes it, in
 * `text3` (components §7). Its menu lists the agent's subscription, then each of its providers, a small heading over
 * each once there is more than the subscription; a model that takes efforts opens them beside it, so the model comes
 * first and then the effort.
 */
export function ModelPill({ choiceKey, agent, menu }: { choiceKey: string; agent: Agent; menu: ReturnType<typeof useModel> }) {
  const pick = usePicks((s) => s.pick);
  if (choiceKey === "new" && !menu.choice.model) return null;
  return (
    <ModelPicker
      groups={menu.groups}
      choice={menu.choice}
      label={(service, name) => modelLabel(agent, service, name)}
      onChoose={(next) => {
        rememberModel(agentIdOf(agent), next);
        if (choiceKey !== "new") pick(choiceKey, next);
      }}
    />
  );
}

export function ModelPicker({
  groups,
  choice,
  onChoose,
  label,
  emptyLabel,
  busy,
  disabled,
  retry,
}: {
  groups: readonly Group[];
  choice: ModelPick;
  onChoose: (pick: ModelPick) => void;
  label: (service: string | null, name: string) => string;
  emptyLabel?: string | undefined;
  busy?: boolean;
  disabled?: boolean;
  retry?: (() => void) | undefined;
}) {
  const t = useT();
  const menus = useContext(CommandMenus);
  const show = !!choice.model;
  const item = (g: Group, m: Group["models"][number]) => {
    const text = label(g.provider, m.name);
    const on = g.provider === choice.service && m.name === choice.model;
    const to = (effort: string) => () => onChoose({ service: g.provider, model: m.name, effort });
    return m.efforts.length === 0 ? (
      <MenuItem key={m.name} checked={on} onClick={to("")}>
        {text}
      </MenuItem>
    ) : (
      <SubMenu
        key={m.name}
        label={text}
        checked={on}
        menu={m.efforts.map((e) => (
          <MenuItem key={e} checked={on && e === choice.effort} onClick={to(e)}>
            {e}
          </MenuItem>
        ))}
      />
    );
  };
  return (
    <DropMenu
      triggerRef={menus?.model}
      label={t("detail.model")}
      disabled={disabled || (!groups.length && !retry)}
      align="end"
      className="max-w-full min-w-0 rounded-pill"
      trigger={
        <Pill icon={Brain} wrap>
          {show ? label(choice.service, choice.model) : (emptyLabel ?? t("detail.models.default"))}
          {show && choice.effort && <span className="text-text3"> {choice.effort}</span>}
        </Pill>
      }
      menu={
        busy ? (
          <MenuItem disabled>{t("errors.configBusy")}</MenuItem>
        ) : retry ? (
          <MenuItem onClick={retry}>{t("devices.retry")}</MenuItem>
        ) : (
          <>
            {groups.map((g, i) =>
              groups.length === 1 && g.provider === null ? (
                g.models.map((m) => item(g, m))
              ) : (
                <Fragment key={g.provider ?? ""}>
                  {i > 0 && <MenuSeparator />}
                  <MenuGroup label={g.name ?? t("detail.subscription")}>{g.models.map((m) => item(g, m))}</MenuGroup>
                </Fragment>
              ),
            )}
          </>
        )
      }
    />
  );
}

/** Keep the selected agent on the trigger even if this device cannot run it (components §11). */
export function AgentPill({ agent, agents, onPick }: { agent: Agent; agents: readonly Agent[]; onPick: (agent: Agent) => void }) {
  const t = useT();
  const mono = useStore((s) => s.marks === "mono");
  const logo = (a: Agent) => (
    <span className="flex size-mark">
      <Logo agent={a} mono={mono} />
    </span>
  );
  return (
    <DropMenu
      label={t("detail.agent")}
      align="end"
      className="rounded-pill"
      trigger={<Pill lead={logo(agent)}>{t(`agent.${agent}`)}</Pill>}
      menu={agents.map((a) => (
        <MenuItem key={a} checked={a === agent} icon={logo(a)} onClick={() => onPick(a)}>
          {t(`agent.${a}`)}
        </MenuItem>
      ))}
    />
  );
}
