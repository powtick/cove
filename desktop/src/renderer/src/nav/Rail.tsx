import { CalendarClock, type LucideIcon, MessagesSquare, MonitorSmartphone } from "lucide-react";
import type { ReactNode } from "react";
import { useDevicesInError } from "../devices/model";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { needsUpdateEntryDot, useAppUpdate } from "../settings/update";
import { type Attention, attentionOf, buildTree, isUsable, RANK, unseenFailures } from "../shared";
import { type Module, useStore } from "../store";
import { useTasks } from "../tasks/store";
import { Avatar, useProfile } from "../ui/Avatar";
import { Icon } from "../ui/Icon";
import { DomainMark } from "./DomainMark";

/** How many sessions the folded rail shows as marks before it says “+N”. */
const MARKS = 4;

/**
 * The icon rail at the far left (feedback 6, after the ChatGPT app; modules §1): it switches modules.
 * With two domains or more the domain mark is on top (DomainMark); then sessions, scheduled tasks and
 * devices; your avatar in the current domain at the bottom opens settings (components §16). The current
 * module sits on a rounded `sel` ground. Every dot is the current domain's (the other domains' are on the
 * mark): Session carries its most urgent session (amber waiting on you before red error, the same rule as a
 * folded branch row); Scheduled Tasks a red dot while one of its tasks' last run failed and nobody has opened it;
 * Devices a red dot while the domain's devices are in error (modules §4“status”). A domain that cannot be used
 * lights none (its states are not known). With the sidebar folded away and
 * the sessions module on screen, the sessions waiting on you or in error follow under a hairline as their
 * own logos, each with its dot at the top right (one click opens one), so nothing that needs you hides. The window controls' row is above it:
 * the rail starts under that row, and a hairline down its right edge parts it from the sidebar.
 */
export function Rail({ onPick }: { onPick?: () => void }) {
  const t = useT();
  const module = useStore((s) => s.module);
  const sidebar = useStore((s) => s.sidebar);
  const tier = useStore((s) => s.tier);
  const snap = useStore((s) => s.snap);
  const openId = useStore((s) => (s.module === "sessions" && s.detail.kind === "session" ? s.detail.id : null));
  const { setModule, openSettings, openSession } = useStore.getState();
  const domain = useStore((s) => s.domain);
  const profile = useProfile();
  const tasks = useTasks((s) => s.tasks);
  const seen = useTasks((s) => s.seen);
  const usable = domain === null || isUsable(snap, domain);
  const urgent = buildTree(snap, { domain })
    .groups.flatMap((g) => g.branches.flatMap((b) => b.sessions))
    .filter((n) => n.attention === "needs_you" || n.attention === "error")
    .sort((a, b) => RANK[a.attention] - RANK[b.attention]);
  const sessionsDot: Attention | null = urgent[0]?.attention ?? null;
  const failed = usable && unseenFailures(tasks, seen).some((task) => task.domain === domain);
  const devicesRed = useDevicesInError();
  const deviceError = usable && domain !== null && devicesRed.has(domain);
  const settingsDot = needsUpdateEntryDot(useAppUpdate());
  const folded = module === "sessions" && tier !== "narrow" && sidebar !== "docked";
  const go = (to: Module) => {
    if (to === "settings") openSettings();
    else setModule(to);
    onPick?.();
  };
  return (
    <nav aria-label={t("nav.modules")} className="side-panel relative flex h-full w-rail shrink-0 flex-col items-center pb-1">
      <div className="drag h-bar w-full shrink-0" />
      {/* The rail's edge: a hairline from under the window controls' row down, so the rail and the sidebar read as two columns. */}
      <span data-rail-edge aria-hidden="true" className="pointer-events-none absolute top-bar right-0 bottom-0 w-px bg-hair" />
      <div className="flex flex-col items-center gap-tight">
        <DomainMark />
        <RailButton
          icon={MessagesSquare}
          name={t("nav.sessions")}
          state={sessionsDot ? t("nav.needsYou", { n: urgent.length }) : null}
          dot={sessionsDot}
          selected={module === "sessions"}
          onClick={() => go("sessions")}
        />
        <RailButton icon={CalendarClock} name={t("nav.tasks")} state={failed ? t("nav.taskFailed") : null} dot={failed ? "error" : null} selected={module === "tasks"} onClick={() => go("tasks")} />
        <RailButton
          icon={MonitorSmartphone}
          name={t("nav.devices")}
          state={deviceError ? t("devices.deviceError") : null}
          dot={deviceError ? "error" : null}
          selected={module === "devices"}
          onClick={() => go("devices")}
        />
      </div>
      {folded && urgent.length > 0 && (
        <section aria-label={t("nav.needsYou", { n: urgent.length })} className="mt-1 flex flex-col items-center gap-tight border-t border-hair pt-1">
          {urgent.slice(0, MARKS).map(({ session }) => (
            <RailButton key={session.id} name={session.title} dot={attentionOf(session)} selected={openId === session.id} onClick={() => openSession(session.id)}>
              <AgentMark agent={session.agent} attention={attentionOf(session)} />
            </RailButton>
          ))}
          {urgent.length > MARKS && (
            <RailButton name={t("nav.needsYou", { n: urgent.length })} onClick={useStore.getState().expandSidebar}>
              <span className="text-caption text-text2">+{urgent.length - MARKS}</span>
            </RailButton>
          )}
        </section>
      )}
      <span className="flex-1" />
      <RailButton name={t("nav.settings")} state={settingsDot ? t("conn.clientOutdated") : null} dot={settingsDot ? "needs_you" : null} selected={module === "settings"} onClick={() => go("settings")}>
        <Avatar profile={profile} size="avatar" />
      </RailButton>
    </nav>
  );
}

/** One rail item, 36 square: the name is the tooltip (no shortcut, components §5); the dot sits at the top right. */
function RailButton({
  icon,
  name,
  state = null,
  dot = null,
  selected = false,
  onClick,
  children,
}: {
  icon?: LucideIcon;
  name: string;
  state?: string | null;
  dot?: Attention | null;
  selected?: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={state ? t("nav.labelWith", { name, state }) : name}
      title={name}
      aria-current={selected ? "page" : undefined}
      onClick={onClick}
      className={`rail-item no-drag pressable relative flex size-rail-item items-center justify-center rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${selected ? "bg-sel text-text" : "text-text2 hover:bg-fill hover:text-text"}`}
    >
      {icon ? <Icon icon={icon} className="size-rail-icon" /> : children}
      {dot && <span className="dot rail-dot" data-attention={dot} aria-hidden="true" />}
    </button>
  );
}
