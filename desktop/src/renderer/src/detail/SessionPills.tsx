import { Brain, type LucideIcon, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useContext } from "react";
import type { SessionConfigItem } from "../data/timeline";
import { useT } from "../i18n";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { CommandMenus, Pill } from "./Choices";

/*
 * A session's settings in its box, in the App (components §7 session config pill), as the agent reports them over
 * ABP: the permission mode at the lower left after ＋, the model and its effort as one pill before send.
 * While a turn runs or a card waits the menus only say to wait for the turn's end: a change now would
 * cut into it. The browser preview draws its own from the samples (Choices.tsx).
 */

type Select = (id: string, value: string) => void;

function Busy() {
  const t = useT();
  return <MenuItem disabled>{t("errors.configBusy")}</MenuItem>;
}

function configIcon(category: string): LucideIcon {
  if (category === "model" || category === "effort") return Brain;
  if (category === "mode") return ShieldCheck;
  return SlidersHorizontal;
}

/**
 * Each setting the agent offers choices for as a pill with its current value (a shield before the
 * permission mode). The new session page passes the values picked so far, before there is a session.
 */
export function Pills({
  config,
  values,
  working,
  onSelect,
}: {
  config: readonly SessionConfigItem[];
  values?: Readonly<Record<string, string>> | undefined;
  working?: boolean | undefined;
  onSelect?: Select | undefined;
}) {
  const menus = useContext(CommandMenus);
  const options = config.filter((opt) => opt.settable && opt.choices.length > 0);
  return (
    <>
      {options.map((opt) => {
        const currentVal = values?.[opt.id] ?? opt.value;
        const currentLabel = opt.choices.find((c) => c.value === currentVal)?.label ?? currentVal;
        return (
          <DropMenu
            key={opt.id}
            triggerRef={opt.category === "mode" ? menus?.permissions : undefined}
            label={opt.label}
            className="rounded-pill"
            trigger={<Pill icon={configIcon(opt.category)}>{currentLabel || opt.label}</Pill>}
            menu={
              working ? (
                <Busy />
              ) : (
                opt.choices.map((c) => (
                  <MenuItem key={c.value} checked={c.value === currentVal} onClick={() => onSelect?.(opt.id, c.value)}>
                    {c.label ?? c.value}
                  </MenuItem>
                ))
              )
            }
          />
        );
      })}
    </>
  );
}
