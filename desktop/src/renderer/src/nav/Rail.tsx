import { Blocks, Inbox, ListTree, type LucideIcon, MessagesSquare, MonitorSmartphone, Settings } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useDevicesInError } from "../devices/model";
import { useDevices } from "../devices/store";
import { useT } from "../i18n";
import { useInbox } from "../inbox/store";
import { AgentMark } from "../marks/AgentMark";
import { Automation } from "../marks/automation";
import { isShown } from "../panes";
import { usePluginsNeedAttention } from "../plugins/api";
import { sidebarOf } from "../room";
import { needsUpdateEntryDot, useAppUpdate } from "../settings/update";
import {
  type Attention,
  attentionOf,
  buildTree,
  conversationsOf,
  domainOfSession,
  inboxMark,
  isUsable,
  RANK,
  type Session,
  type SessionNode,
  type Snapshot,
  sessionTitle,
  topicOfSession,
} from "../shared";
import { type Module, useStore } from "../store";
import { useTasks } from "../tasks/store";
import { Icon } from "../ui/Icon";
import { useRailGround } from "./lights";
import { useModuleDomains, useModuleOn } from "./modules";
import { ScopeButton } from "./ScopeButton";

/** How many sessions the folded rail shows as marks before it says “+N”. */
const MARKS = 4;
/** The most the inbox's number says. */
const MANY = 99;

/**
 * The icon rail at the far left (feedback 6, after the ChatGPT app; modules §1): it switches modules: topics, sessions, the
 * inbox, automations, plugins and devices; the gear at the bottom opens settings, the domain filter sits above it. The current
 * module sits on a rounded `sel` ground. Every number and dot covers every joined domain, whatever the filter shows: the
 * inbox how many wait for the user, or that there is something to read. Topics and Sessions carry a dot only for domains
 * whose hub has no inbox: the most urgent session in a topic and in none (amber waiting on you before red error, the same rule as a folded row); Automations a
 * red dot while one's latest failure has not been looked at; Plugins a red dot while one is signed out or stopped
 * working; Devices a red dot while a domain's devices are in error (modules §4“status”). A domain that cannot be used
 * lights none (its states are not known). With the sidebar folded away and
 * the topics or the sessions on screen, those of them waiting on you or in error follow under a hairline as their own logos,
 * each with its dot at the top right (one click opens one), so nothing that needs you hides. The window controls' row
 * is above it: the rail starts under that row, and a hairline down its right edge parts it from the sidebar. With no
 * sidebar beside it the row runs into the main area's bar, and the rail takes the main area's ground (useRailGround).
 */
export function Rail({ onPick }: { onPick?: () => void }) {
  const t = useT();
  const module = useStore((s) => s.module);
  const sidebar = useStore(sidebarOf);
  const tier = useStore((s) => s.tier);
  const snap = useStore((s) => s.snap);
  const { setModule, openSettings } = useStore.getState();
  const tasks = useTasks((s) => s.tasks);
  const topics = useModuleOn("topics");
  const inbox = useModuleOn("inbox");
  const automations = useModuleOn("automations");
  const plugins = useModuleOn("plugins");
  const pluginStopped = usePluginsNeedAttention();
  const usable = (domain: string) => isUsable(snap, domain);
  const { inTopics, alone } = urgentOf(snap);
  const failed = tasks.some((task) => task.failed && usable(task.domain));
  const devicesRed = useDevicesInError(useDevices((s) => s.rounds));
  const deviceError = [...devicesRed].some(usable);
  const settingsDot = needsUpdateEntryDot(useAppUpdate());
  const ground = useRailGround();
  const folded: readonly SessionNode[] = tier === "narrow" || sidebar === "docked" ? [] : module === "topics" ? inTopics : module === "sessions" ? alone : [];
  // Where a domain has the inbox, that is the one place that says what waits (inbox §2).
  const told = useModuleDomains("inbox");
  const needing = (all: readonly SessionNode[]) => {
    const nodes = told === null ? [] : all.filter(({ session }) => !told.includes(domainOfSession(snap, session.id) ?? ""));
    return { state: nodes.length > 0 ? t("nav.needsYou", { n: nodes.length }) : null, dot: nodes[0]?.attention ?? null };
  };
  const go = (to: Module) => {
    if (to === "settings") openSettings();
    else setModule(to);
    onPick?.();
  };
  return (
    <nav aria-label={t("nav.modules")} className={`${ground} relative flex h-full w-rail shrink-0 flex-col items-center pb-1`}>
      <div className="drag h-bar w-full shrink-0" />
      {/* The rail's edge: a hairline from under the window controls' row down, so the rail and the sidebar read as two columns. */}
      <span data-rail-edge aria-hidden="true" className="pointer-events-none absolute top-bar right-0 bottom-0 w-px bg-hair" />
      <div className="flex flex-col items-center gap-tight">
        {topics && <RailButton icon={ListTree} name={t("nav.topics")} {...needing(inTopics)} selected={module === "topics"} onClick={() => go("topics")} />}
        <RailButton icon={MessagesSquare} name={t("nav.sessions")} {...needing(alone)} selected={module === "sessions"} onClick={() => go("sessions")} />
        {inbox && <InboxButton selected={module === "inbox"} onClick={() => go("inbox")} />}
        {automations && (
          <RailButton icon={Automation} name={t("nav.tasks")} state={failed ? t("nav.taskFailed") : null} dot={failed ? "error" : null} selected={module === "tasks"} onClick={() => go("tasks")} />
        )}
        {plugins && (
          <RailButton
            icon={Blocks}
            name={t("nav.plugins")}
            state={pluginStopped ? t("nav.pluginAttention") : null}
            dot={pluginStopped ? "error" : null}
            selected={module === "plugins"}
            onClick={() => go("plugins")}
          />
        )}
        <RailButton
          icon={MonitorSmartphone}
          name={t("nav.devices")}
          state={deviceError ? t("devices.deviceError") : null}
          dot={deviceError ? "error" : null}
          selected={module === "devices"}
          onClick={() => go("devices")}
        />
      </div>
      <Folded sessions={folded} />
      <span className="flex-1" />
      <ScopeButton onPick={onPick} />
      <RailButton
        name={t("nav.settings")}
        state={settingsDot ? t("conn.clientOutdated") : null}
        dot={settingsDot ? "needs_you" : null}
        selected={module === "settings"}
        onClick={() => go("settings")}
        icon={Settings}
      />
    </nav>
  );
}

/** The inbox, with how many wait for the user in all domains; with none, a green dot while there is something to read. */
function InboxButton({ selected, onClick }: { selected: boolean; onClick: () => void }) {
  const t = useT();
  const entries = useInbox((s) => s.entries);
  const moves = useInbox((s) => s.moves);
  const { todo, unread } = useMemo(() => inboxMark(entries, moves), [entries, moves]);
  const state = todo > 0 ? t("inbox.count", { n: todo }) : unread ? t("inbox.toRead") : null;
  return <RailButton icon={Inbox} name={t("nav.inbox")} state={state} count={todo} dot={todo === 0 && unread ? "done" : null} selected={selected} onClick={onClick} />;
}

/** The sessions waiting on you or in error, the most urgent first: the ones in topics, and the others. */
function urgentOf(snap: Snapshot): { readonly inTopics: readonly SessionNode[]; readonly alone: readonly SessionNode[] } {
  // Terminals show their status on their own rows only (components §1).
  const urgent = buildTree(conversationsOf(snap))
    .groups.flatMap((g) => g.branches.flatMap((b) => b.sessions))
    .filter((n) => n.attention === "needs_you" || n.attention === "error")
    .sort((a, b) => RANK[a.attention] - RANK[b.attention]);
  const inTopic = ({ session }: SessionNode) => topicOfSession(snap, session.id) !== undefined;
  return { inTopics: urgent.filter(inTopic), alone: urgent.filter((n) => !inTopic(n)) };
}

/** What needs you in a sidebar that is folded away. */
function Folded({ sessions }: { sessions: readonly SessionNode[] }) {
  const t = useT();
  const { expandSidebar } = useStore.getState();
  if (sessions.length === 0) return null;
  const label = t("nav.needsYou", { n: sessions.length });
  return (
    <section aria-label={label} className="mt-1 flex flex-col items-center gap-tight border-t border-hair pt-1">
      {sessions.slice(0, MARKS).map(({ session }) => (
        <UrgentButton key={session.id} session={session} />
      ))}
      {sessions.length > MARKS && (
        <RailButton name={label} onClick={expandSidebar}>
          <span className="text-caption text-text2">+{sessions.length - MARKS}</span>
        </RailButton>
      )}
    </section>
  );
}

/** A session that needs you, with the sidebar it is listed in folded away: it opens where it belongs. */
function UrgentButton({ session }: { session: Session }) {
  const t = useT();
  const shown = useStore((s) => isShown(s, session.id));
  const attention = attentionOf(session);
  return (
    <RailButton name={sessionTitle(session, t)} dot={attention} selected={shown} onClick={() => useStore.getState().openCalled(session.id)}>
      <AgentMark agent={session.agent} attention={attention} />
    </RailButton>
  );
}

/** One rail item, 36 square: the name is the tooltip (no shortcut, components §5); the dot sits at the top right. */
function RailButton({
  icon,
  name,
  state = null,
  dot = null,
  count = 0,
  selected = false,
  onClick,
  children,
}: {
  icon?: LucideIcon;
  name: string;
  state?: string | null;
  dot?: Attention | null;
  count?: number;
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
      {count > 0 && (
        <span className="topic-waits rail-count" aria-hidden="true">
          {count > MANY ? `${MANY}+` : count}
        </span>
      )}
      {dot && <span className="dot rail-dot" data-attention={dot} aria-hidden="true" />}
    </button>
  );
}
