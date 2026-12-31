import { CONNECT_LINK_PREFIX } from "@cove/backend/ops";
import { PanelLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { live } from "./data/live";
import { Detail } from "./detail/Detail";
import { DevPanel } from "./dev/DevPanel";
import { DevicesMain } from "./devices/DevicesPage";
import { openJoinDomain } from "./devices/store";
import { useT } from "./i18n";
import { CardDrawer } from "./inbox/CardDrawer";
import { InboxPage } from "./inbox/InboxPage";
import { useGlobalKeys } from "./keys";
import { Rail } from "./nav/Rail";
import { FirstLaunch } from "./onboard/FirstLaunch";
import { inElectron, usePlatform } from "./platform";
import { PluginsMain } from "./plugins/PluginsPage";
import { sidebarOf } from "./room";
import { resolveTheme, SYSTEM_DARK } from "./settings/preferences";
import { SettingsMain } from "./settings/SettingsPage";
import { useSettings } from "./settings/store";
import { useAppUpdateStore } from "./settings/update";
import { Sidebar } from "./sidebar/Sidebar";
import { WindowControls } from "./sidebar/WindowControls";
import { hasSidebar, useStore } from "./store";
import { TasksPage } from "./tasks/TasksPage";
import { TopicRepos } from "./topics/Repos";
import { TopicForm } from "./topics/TopicForm";
import { TopicsPage } from "./topics/TopicsPage";
import { ConfirmHost } from "./ui/Confirm";
import { IconButton } from "./ui/IconButton";
import { Presence } from "./ui/Presence";
import { SystemNotice } from "./ui/SystemNotice";

const showPanel = !inElectron && new URLSearchParams(location.search).get("panel") !== "0";

/**
 * The window (feedback 6, modules §1): the icon rail | the sidebar, whose content follows the module |
 * the main area. Wide: the sidebar docked, or folded away so only the rail is left; medium: the rail,
 * the sidebar called over the main area; narrow (only in a browser): one page at a time, the rail
 * called over it from the button at the top left. Two topics' sessions side by side need room: a sidebar that
 * leaves too little gives way while they are (room.ts). The inbox, the devices and the plugins have no
 * sidebar: their page starts right of the rail.
 */
function MainPage() {
  const module = useStore((s) => s.module);
  if (module === "topics") return <TopicsPage />;
  if (module === "inbox") return <InboxPage />;
  if (module === "settings") return <SettingsMain />;
  if (module === "tasks") return <TasksPage />;
  if (module === "plugins") return <PluginsMain />;
  return module === "devices" ? <DevicesMain /> : <Detail />;
}

/** The page, and a plugin's card next to it; one box for both, where the keyboard finds its way between them. */
function Main() {
  const page = useRef<HTMLDivElement>(null);
  return (
    <div ref={page} className="contents">
      <MainPage />
      <CardDrawer page={page} />
    </div>
  );
}

function Window() {
  const tier = useStore((s) => s.tier);
  const sidebar = useStore(sidebarOf);
  const page = useStore((s) => s.page);
  const module = useStore((s) => s.module);
  const settingsPage = useStore((s) => s.settingsPage);
  const railOpen = useStore((s) => s.railOpen);
  const first = useStore((s) => s.first);
  const { setSidebar, setRailOpen } = useStore.getState();
  if (first) return <FirstLaunch />;
  const main = <Main />;
  const sidebarShown = hasSidebar(module);
  const overlay = sidebarShown && sidebar === "overlay";
  if (tier === "narrow") {
    const listPage = module === "sessions" || module === "topics" || module === "tasks" ? page === "list" : module === "settings" && settingsPage === "nav";
    return (
      <>
        {listPage ? <Sidebar variant="page" /> : main}
        {railOpen && <div className="absolute inset-0 z-20" aria-hidden="true" onClick={() => setRailOpen(false)} />}
        <Presence className="sidebar-overlay absolute inset-y-0 left-0 z-20 shadow-modal">{railOpen && <Rail />}</Presence>
      </>
    );
  }
  return (
    <>
      <Rail />
      {sidebarShown && sidebar === "docked" && <Sidebar variant="docked" />}
      {main}
      {overlay && <div className="absolute inset-y-0 right-0 left-rail z-20" aria-hidden="true" onClick={() => setSidebar("rail")} />}
      <Presence className="sidebar-overlay absolute inset-y-0 left-rail z-20 shadow-modal">{overlay && <Sidebar variant="overlay" />}</Presence>
      <ControlsRow />
    </>
  );
}

/**
 * The top row over the rail and the sidebar: the OS's window controls (macOS traffic lights; gray
 * stand-ins in the browser preview), then the button that folds the sidebar away and brings it back
 * (⌘\); a module without a sidebar has no button. It stays put whatever the sidebar does; the
 * rail and the sidebar start under it.
 */
function ControlsRow() {
  const t = useT();
  const shown = useStore((s) => sidebarOf(s) !== "rail");
  const foldable = useStore((s) => hasSidebar(s.module));
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  return (
    <div className="pointer-events-none absolute top-0 left-0 z-30 flex h-bar items-center gap-1 px-2">
      <WindowControls />
      {foldable && (
        <span className="pointer-events-auto">
          <IconButton icon={PanelLeft} label={t(shown ? "nav.collapse" : "nav.expand")} onClick={toggleSidebar} />
        </span>
      )}
    </div>
  );
}

export function App() {
  const theme = useStore((s) => s.theme);
  const lang = useStore((s) => s.lang);
  const popup = useStore((s) => s.popup);
  const accent = useStore((s) => s.accent);
  const platform = usePlatform();
  const width = useStore((s) => s.width);
  const tier = useStore((s) => s.tier);
  const measureFrame = useStore((s) => s.measureFrame);
  const frame = useRef<HTMLDivElement>(null);
  useGlobalKeys();

  useEffect(() => {
    if (!live) return;
    const system = matchMedia(SYSTEM_DARK);
    const sync = () => {
      if (useSettings.getState().appearance === "system") useStore.getState().setTheme(resolveTheme("system", system.matches));
    };
    system.addEventListener("change", sync);
    return () => system.removeEventListener("change", sync);
  }, []);

  useLayoutEffect(() => {
    const html = document.documentElement;
    html.dataset.theme = theme;
    html.dataset.popup = popup;
    html.lang = lang === "zh" ? "zh-CN" : "en";
    if (accent === "system") delete html.dataset.accent;
    else html.dataset.accent = accent;
  }, [theme, lang, popup, accent]);

  // Keep the window-wide client update state synced with the main process (or preview updater).
  useEffect(() => platform.update.onState((state) => useAppUpdateStore.setState({ state })), [platform]);

  // Switches take the OS highlight color (foundations §Colors “Switches follow the system”).
  useEffect(
    () =>
      platform.onAccentColor((color) => {
        const root = document.documentElement.style;
        if (color) root.setProperty("--system-accent", color);
        else root.removeProperty("--system-accent");
      }),
    [platform],
  );

  // A pairing link opened from outside (design/flows.md §19): first launch pairs with it in place; with a
  // domain already on this computer, the device module's Join Domain opens with the link filled in.
  useEffect(
    () =>
      platform.onOpenUrl((url) => {
        if (!url.toLowerCase().startsWith(CONNECT_LINK_PREFIX)) return;
        const store = useStore.getState();
        if (store.first || store.snap.domains.length === 0) {
          useSettings.setState({ pendingLink: url });
          store.setFirst(true);
          return;
        }
        openJoinDomain(url);
      }),
    [platform],
  );

  useLayoutEffect(() => {
    document.documentElement.dataset.tier = tier;
  }, [tier]);

  // The layout follows the width of the app's frame (the window, or a dev-panel width preset).
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measureFrame(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureFrame]);

  const fixed = typeof width === "number";
  return (
    <div className={`flex h-full justify-center ${fixed ? "bg-page" : ""}`}>
      <div ref={frame} style={fixed ? { width } : undefined} className={`app-frame relative flex h-full max-w-full overflow-hidden ${fixed ? "flex-none" : "flex-1"}`}>
        <Window />
      </div>
      <ConfirmHost />
      <TopicForm />
      <TopicRepos />
      {showPanel && <DevPanel />}
      <SystemNotice />
    </div>
  );
}
