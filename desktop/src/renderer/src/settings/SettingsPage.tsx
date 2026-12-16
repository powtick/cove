import { Bell, Info, type LucideIcon, SlidersHorizontal } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { loadNotifyPrefsOnHub, retryDomainConnectionOnHub, updateNotifyPrefOnHub, useDomainReady, useNotifyPrefsState, usePushDomains } from "../data/settings-web";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { CoveLogo } from "../marks/CoveLogo";
import { PageBar } from "../nav/PageBar";
import { usePlatform } from "../platform";
import { type Agent, STRINGS, UI_AGENTS } from "../shared";
import { SidebarHead, type SidebarVariant } from "../sidebar/SidebarHead";
import { SETTINGS_GROUPS, type SettingsGroup, useStore } from "../store";
import { Avatar, useProfile } from "../ui/Avatar";
import { Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { AccountPage } from "./Account";
import { AppUpdate } from "./AppUpdate";
import { DomainNoticeBanner } from "./DomainNoticeBanner";
import { resolveLanguage, resolveTheme, SYSTEM_DARK } from "./preferences";
import { AppVersion, SettingsHeader, SettingsRow, SettingsSection, SettingsSelect } from "./SettingsParts";
import { type Appearance, type Language, useSettings } from "./store";
import { hasAppUpdate, useAppUpdate } from "./update";

/** Each group's line icon; Account leads with your avatar instead (components §16). */
const ICONS: Record<Exclude<SettingsGroup, "account">, LucideIcon> = {
  general: SlidersHorizontal,
  notifications: Bell,
  about: Info,
};

/** The groups: Notifications only while some domain's hub has push on (push.md); a browser tab's samples always have it. */
function useGroups(): readonly SettingsGroup[] {
  const push = usePushDomains();
  return push !== null && push.length === 0 ? SETTINGS_GROUPS.filter((g) => g !== "notifications") : SETTINGS_GROUPS;
}

/** The group on screen: the one chosen, or General when the chosen one is not there now (push went off everywhere). */
function useShownGroup(): SettingsGroup {
  const group = useStore((s) => s.settingsGroup);
  return useGroups().includes(group) ? group : "general";
}

/** One group in the settings navigation: a sidebar row (same size and ground as the other modules' rows). */
function SettingsNavRow({
  groupKey,
  icon,
  label,
  state = null,
  dot = false,
  selected,
  tabIndex,
  onClick,
  onKeyDown,
}: {
  groupKey: SettingsGroup;
  icon: ReactNode;
  label: string;
  state?: string | null;
  dot?: boolean;
  selected: boolean;
  tabIndex: number;
  onClick: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      data-settings-nav={groupKey}
      aria-label={state ? t("nav.labelWith", { name: label, state }) : undefined}
      tabIndex={tabIndex}
      aria-current={selected ? "page" : undefined}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className={`no-drag mx-1 flex h-row items-center gap-1 rounded-row px-1 text-base text-text outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${selected ? "bg-sel" : "hover:bg-fill"}`}
    >
      {/* The lead is as wide as Account's avatar, so every label starts at the same place. */}
      <span className="flex w-avatar-sm shrink-0 justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {dot && <span className="dot shrink-0" data-attention="needs_you" aria-hidden="true" />}
    </button>
  );
}

/**
 * The settings sidebar: the rail's avatar opens the module and the rail switches away, so nothing leads
 * back (feedback 6). “Settings”, then its groups (modules §3). ↑↓ Home End move between groups (one tab
 * stop, the focus follows the selection). The one-column layout shows it as a page.
 */
export function SettingsNav({ variant }: { variant: SidebarVariant }) {
  const t = useT();
  const group = useShownGroup();
  const groups = useGroups();
  const { setSettingsGroup, setSidebar } = useStore.getState();
  const navRef = useRef<HTMLDivElement>(null);
  const roving = variant !== "page";
  const profile = useProfile();
  const update = useAppUpdate();
  const aboutDot = hasAppUpdate(update);
  const aboutState = aboutDot ? t(update.required ? "conn.clientOutdated" : "settings.update.available") : null;

  // Keep keyboard focus and current selection in sync so a focus ring never lingers on another row.
  useEffect(() => {
    if (!roving) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !navRef.current?.contains(active)) return;
    const focused = active.dataset.settingsNav;
    if (!focused || focused === group) return;
    if (active.matches(":focus-visible")) navRef.current.querySelector<HTMLButtonElement>(`[data-settings-nav="${group}"]`)?.focus();
    else active.blur();
  }, [group, roving]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!roving) return;
    const idx = groups.indexOf(group);
    let next: SettingsGroup | undefined;
    if (e.key === "ArrowDown") next = groups[(idx + 1) % groups.length];
    else if (e.key === "ArrowUp") next = groups[(idx - 1 + groups.length) % groups.length];
    else if (e.key === "Home") next = groups[0];
    else if (e.key === "End") next = groups[groups.length - 1];
    if (!next) return;
    e.preventDefault();
    setSettingsGroup(next);
    requestAnimationFrame(() => navRef.current?.querySelector<HTMLButtonElement>(`[data-settings-nav="${next}"]`)?.focus());
  };

  return (
    <>
      <SidebarHead variant={variant}>
        <h1 className="m-0 min-w-0 flex-1 truncate px-1 text-title text-text">{t("settings.title")}</h1>
      </SidebarHead>
      <div ref={navRef} className="flex flex-col">
        {groups.map((g) => (
          <SettingsNavRow
            key={g}
            groupKey={g}
            icon={g === "account" ? <Avatar profile={profile} size="avatar-sm" /> : <Icon icon={ICONS[g]} className="text-text2" />}
            label={t(`settings.groups.${g}`)}
            state={g === "about" ? aboutState : null}
            dot={g === "about" && aboutDot}
            selected={roving && g === group}
            tabIndex={roving ? (g === group ? 0 : -1) : 0}
            onClick={() => {
              setSettingsGroup(g);
              if (variant === "overlay") setSidebar("rail");
            }}
            onKeyDown={onKeyDown}
          />
        ))}
      </div>
    </>
  );
}

/**
 * The settings module's main area: the chosen group's page, centred at `page` width. Its title is the
 * page's own header; the bar only moves the window, and in the one-column layout leads back to the groups.
 */
export function SettingsMain() {
  const tier = useStore((s) => s.tier);
  const group = useShownGroup();
  const { back } = useStore.getState();
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-canvas">
      <PageBar back={tier === "narrow" ? back : undefined} />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <div className="mx-auto flex max-w-page flex-col gap-3">
          {group === "account" && <AccountPage />}
          {group === "general" && <General />}
          {group === "notifications" && <Notifications />}
          {group === "about" && <About />}
        </div>
      </div>
    </main>
  );
}

const AGENTS: (Agent | "last")[] = ["last", ...UI_AGENTS];

function General() {
  const t = useT();
  const s = useSettings();
  const mono = useStore((st) => st.marks === "mono");
  const { setTheme, setLang } = useStore.getState();
  return (
    <>
      <SettingsHeader title={t("settings.groups.general")} />
      <SettingsSection>
        <SettingsRow label={t("settings.appearance")}>
          <SettingsSelect<Appearance>
            label={t("settings.appearance")}
            value={s.appearance}
            options={["system", "light", "dark"]}
            name={(v) => t(`settings.${v}`)}
            onChange={(appearance) => {
              s.set({ appearance });
              setTheme(live ? resolveTheme(appearance, matchMedia(SYSTEM_DARK).matches) : appearance === "light" ? "light" : "dark");
            }}
          />
        </SettingsRow>
        <SettingsRow label={t("settings.language")}>
          {/* Each language is named in itself. */}
          <SettingsSelect<Language>
            label={t("settings.language")}
            value={s.language}
            options={["system", "en", "zh"]}
            name={(v) => (v === "system" ? t("settings.system") : v === "en" ? STRINGS.en.dev.en : STRINGS.zh.dev.zh)}
            onChange={(language) => {
              s.set({ language });
              setLang(live ? resolveLanguage(language, navigator.language) : language === "en" ? "en" : "zh");
            }}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("settings.newSession")}>
        <SettingsRow label={t("settings.defaultAgent")}>
          <SettingsSelect
            label={t("settings.defaultAgent")}
            value={s.agent}
            options={AGENTS}
            name={(v) => (v === "last" ? t("settings.lastUsed") : t(`agent.${v}`))}
            icon={(v) =>
              v === "last" ? null : (
                <span className="flex size-mark">
                  <Logo agent={v} mono={mono} />
                </span>
              )
            }
            onChange={(agent) => s.set({ agent })}
          />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

const NOTIFY_KEYS = [
  { ui: "needsYou", wire: "pending" },
  { ui: "done", wire: "done" },
  { ui: "error", wire: "error" },
  { ui: "sound", wire: "sound" },
] as const;

function HubNotifications() {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const activeDomain = useStore((s) => s.domain);
  const [picked, setPicked] = useState<string | null>(activeDomain);
  // Only the domains whose hub has push on: a client shows no notification settings for the others (push.md).
  const push = usePushDomains();
  const domains = snap.domains.filter((d) => push?.includes(d.id) ?? true);
  const listed = (id: string | null) => (id !== null && domains.some((d) => d.id === id) ? id : undefined);
  const hubId = listed(picked) ?? listed(activeDomain) ?? domains[0]?.id;
  const ready = useDomainReady(hubId);
  const confirmed = useNotifyPrefsState((s) => (hubId ? s.byHub[hubId] : undefined));
  const loading = useNotifyPrefsState((s) => hubId !== undefined && s.loading[hubId] === true);
  const prefs = confirmed ?? { pending: true, done: true, error: true, sound: true };

  useEffect(() => {
    if (hubId && ready) runDetached("notify.prefs", loadNotifyPrefsOnHub(hubId));
  }, [hubId, ready]);

  return (
    <>
      <SettingsHeader title={t("settings.groups.notifications")} />
      {hubId && <OpsBanner opKey={`notify:${hubId}`} />}
      {hubId && <DomainNoticeBanner hubId={hubId} onRetry={() => retryDomainConnectionOnHub(hubId)} />}
      {domains.length > 1 && hubId && (
        <SettingsSection>
          <SettingsRow label={t("settings.domainLabel")}>
            <SettingsSelect label={t("settings.domainLabel")} value={hubId} options={domains.map((d) => d.id)} name={(id) => domains.find((d) => d.id === id)?.name ?? id} onChange={setPicked} />
          </SettingsRow>
        </SettingsSection>
      )}
      <SettingsSection>
        {NOTIFY_KEYS.map(({ ui, wire }) => (
          <SettingsRow key={ui} label={t(`settings.notify.${ui}`)}>
            <Switch
              checked={prefs[wire]}
              disabled={!ready || !confirmed || loading}
              onChange={(v) => {
                if (hubId && ready) runDetached("notify.set_prefs", updateNotifyPrefOnHub(hubId, wire, v));
              }}
              label={t(`settings.notify.${ui}`)}
            />
          </SettingsRow>
        ))}
      </SettingsSection>
    </>
  );
}

function Notifications() {
  const t = useT();
  const notify = useSettings((s) => s.notify);
  const set = useSettings((s) => s.set);
  if (live) return <HubNotifications />;
  const keys = ["needsYou", "done", "error", "sound"] as const;
  return (
    <>
      <SettingsHeader title={t("settings.groups.notifications")} />
      <SettingsSection>
        {keys.map((k) => (
          <SettingsRow key={k} label={t(`settings.notify.${k}`)}>
            <Switch checked={notify[k]} onChange={(v) => set({ notify: { ...notify, [k]: v } })} label={t(`settings.notify.${k}`)} />
          </SettingsRow>
        ))}
      </SettingsSection>
    </>
  );
}

function About() {
  const t = useT();
  const platform = usePlatform();
  const domain = useStore((s) => s.domain);
  useEffect(() => {
    runDetached("update.check", platform.update.check());
  }, [platform]);
  return (
    <>
      <SettingsHeader title={t("settings.groups.about")} />
      <div className="flex flex-col items-center gap-2 pt-4">
        <CoveLogo className="size-logo text-text" />
        <span className="text-title text-text">Cove</span>
        <AppVersion />
        <AppUpdate currentHubId={domain ?? undefined} />
      </div>
    </>
  );
}
