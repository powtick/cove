import { Plus } from "lucide-react";
import { useMemo } from "react";
import { useDevicesInError } from "../devices/model";
import { useT } from "../i18n";
import { currentDomain, type DomainDot, domainDot, initialOf, isMultiDomain, isUsable, othersDot, unseenFailures } from "../shared";
import { useStore } from "../store";
import { useTasks } from "../tasks/store";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";

/**
 * Domains that are red from outside their sessions (modules §1“Domain”“a domain's dot”): a task's last run failed
 * and nobody has opened it, or its devices are in error (modules §4“status”). Sessions in error are the rules' own.
 */
function useRedDomains(): ReadonlySet<string> {
  const tasks = useTasks((s) => s.tasks);
  const seen = useTasks((s) => s.seen);
  const devices = useDevicesInError();
  return useMemo(() => new Set([...unseenFailures(tasks, seen).map((task) => task.domain), ...devices]), [tasks, seen, devices]);
}

/** A domain's mark: its first character on a neutral square (components §3); never a color of its own. */
function Mark({ name, small = false, faded = false }: { name: string; small?: boolean; faded?: boolean }) {
  return (
    <span
      data-domain-mark={small ? "small" : "rail"}
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-row border border-hair bg-fill2 font-semibold text-text select-none ${small ? "size-domain-mark-sm text-caption" : "size-domain-mark text-small"} ${faded ? "faded" : ""}`}
    >
      {initialOf(name)}
    </span>
  );
}

function Dot({ state }: { state: DomainDot | null }) {
  return state ? <span className="dot shrink-0" data-attention={state} aria-hidden="true" /> : null;
}

/**
 * The domain mark (modules §1“Domain”, components §3): the rail's top cell, only with two domains or more.
 * The current domain's first character; faded while that domain cannot be used. A dot when another domain
 * has a session waiting on you (amber) or an error (red). The menu grows to its right: every domain in the
 * order joined (small mark, the whole name, its dot), the current one checked; then “+ Join Domain”, which goes
 * to the device module and opens its Join Domain drawer (modules §4). ⌃⌘1–⌃⌘9 switch without opening it (keys.ts).
 */
export function DomainMark() {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const current = useStore((s) => s.domain);
  const setDomain = useStore((s) => s.setDomain);
  const red = useRedDomains();
  const domain = snap.domains.find((d) => d.id === currentDomain(snap, current));
  if (!domain || !isMultiDomain(snap)) return null;
  const dot = othersDot(snap, domain.id, red);
  const name = t("nav.domainNamed", { name: domain.name });
  const state = dot === "needs_you" ? t("nav.othersNeedYou") : dot === "error" ? t("nav.othersError") : null;
  return (
    <DropMenu
      side="right"
      fit
      label={state ? t("nav.labelWith", { name, state }) : name}
      title={domain.name}
      className="rail-item relative flex size-rail-item items-center justify-center rounded-row hover:bg-fill"
      trigger={
        <>
          <Mark name={domain.name} faded={!isUsable(snap, domain.id)} />
          {dot && <span className="dot rail-dot" data-attention={dot} aria-hidden="true" />}
        </>
      }
      menu={
        <>
          {snap.domains.map((d) => {
            const its = domainDot(snap, d.id, red.has(d.id));
            return (
              <MenuItem key={d.id} wrap mark={<Mark name={d.name} small />} end={<Dot state={its} />} checked={d.id === domain.id} onClick={() => setDomain(d.id)}>
                {d.name}
                {its && <span className="sr-only">{t("nav.labelWith", { name: "", state: t(`nav.domainStates.${its}`) })}</span>}
              </MenuItem>
            );
          })}
          <MenuSeparator />
          <MenuItem
            mark={
              <span className="flex size-domain-mark-sm shrink-0 items-center justify-center text-text3 group-data-highlighted/item:text-text">
                <Icon icon={Plus} />
              </span>
            }
            onClick={() => useStore.getState().openDrawer({ kind: "joinDomain" })}
          >
            {t("devices.joinDomain")}
          </MenuItem>
        </>
      }
    />
  );
}
