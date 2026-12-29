import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CONNECT_LINK_SCHEME } from "@cove/backend/ops";
import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, type MenuItemConstructorOptions, nativeTheme, powerMonitor, shell, systemPreferences } from "electron";
import tokens from "../../../design/tokens/tokens.json";
import { CHANNEL, type NoticeTarget, type WindowAction } from "../shared/bridge";
import { runDetached, setDetachedErrorSink } from "../shared/detached";
import { accelerator, type Command } from "../shared/shortcuts";
import strings from "../shared/strings.json";
import { UPDATES_ENABLED } from "../shared/version";
import { clampZoom, stepZoom, type ZoomMove } from "../shared/zoom";
import { systemClock } from "./clock";
import { RENDERER_DEV_URL } from "./config";
import { allowsFrameNavigation } from "./frame-navigation";
import type { Hub } from "./hub";
import { isAppPage, startHub } from "./hub-app";
import { IdleWatch } from "./idle";
import { handleHubIpc, handleUpdateIpc } from "./ipc";
import { logFailure } from "./log";
import { macSystem, OpenWith } from "./open-with";
import { PageInbox } from "./page-inbox";
import { QuickLook } from "./preview";
import { AppUpdater } from "./update";

// The renderer starts in the dark theme; paint the window the same color before it loads so it never flashes white.
const BACKGROUND = tokens.color.dark.win;

let main: BrowserWindow | null = null;
let hub: Hub | null = null;
let updates: AppUpdater | undefined;
/** cove:// links and clicked notifications, for the page in the window (kept while there is none, or it loads). */
const inbox = new PageInbox();
const preview = new QuickLook();
/** Other apps on this Mac for a file (design/files.md §8); none elsewhere. */
const openWith =
  process.platform === "darwin"
    ? new OpenWith(
        macSystem(shell.openPath, () => systemClock.now()),
        () => app.getPath("downloads"),
      )
    : undefined;

/** The computer's keyboard and mouse, told to each page the window loads while it is up (presence). */
const idle = new IdleWatch({
  clock: systemClock,
  // A locked screen is nobody at the computer, at once.
  idle: () => (powerMonitor.getSystemIdleState(1) === "locked" ? Number.POSITIVE_INFINITY : powerMonitor.getSystemIdleTime() * 1000),
  tell: (sample) => {
    hub?.idle(sample);
    main?.webContents.send(CHANNEL.idle, sample);
  },
});

/**
 * Zoom for the whole window, kept across launches (design/foundations.md §Type): macOS's text size setting
 * does not reach Electron, so “View” offers zoom in, zoom out and actual size instead.
 */
const zoomFile = () => join(app.getPath("userData"), "zoom.json");
let zoom = 1;

function loadZoom(): number {
  try {
    return clampZoom((JSON.parse(readFileSync(zoomFile(), "utf8")) as { factor?: unknown }).factor);
  } catch {
    return 1;
  }
}

function moveZoom(move: ZoomMove): void {
  zoom = stepZoom(zoom, move);
  main?.webContents.setZoomFactor(zoom);
  try {
    writeFileSync(zoomFile(), JSON.stringify({ factor: zoom }));
  } catch {
    // Not remembered next launch; the window is still zoomed.
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: BACKGROUND,
    titleBarStyle: "hidden",
    // Centered in the sidebar's top bar (tokens size.desktop.bar); the lights are 14 px tall.
    trafficLightPosition: { x: 16, y: (tokens.size.desktop.bar - 14) / 2 },
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  main = win;
  win.once("ready-to-show", () => win.show());
  win.webContents.on("did-start-loading", () => {
    setNavigation(false, false);
    inbox.unloaded();
  });
  win.webContents.on("did-finish-load", () => {
    win.webContents.setZoomFactor(zoom);
    idle.start();
    inbox.loaded((channel, value) => win.webContents.send(channel, value));
  });
  win.on("closed", () => {
    preview.clear();
    if (main === win) {
      main = null;
      setNavigation(false, false);
    }
    inbox.unloaded();
    hub?.closeAll();
  });
  // A connection belongs to the page that opened it: a new page (a reload) brings new ABP engines. Only a
  // page that actually replaced the old one counts; did-start-navigation also fires for one will-navigate stops.
  win.webContents.on("did-navigate", () => hub?.closeAll());
  // The window shows the app's page and nothing else; the bridge must never reach another page.
  win.webContents.on("will-navigate", (details) => {
    if (isAppPage(details.url)) return;
    details.preventDefault();
    if (/^https?:/.test(details.url)) runDetached("open_external", shell.openExternal(details.url));
  });
  // The app can load its fixed HTML shell and PDF blobs. The shell cannot navigate itself or other
  // frames (design/files.md §7). Electron's PDF viewer is the only installed extension.
  const shellUrl = new URL("file-preview.html", RENDERER_DEV_URL ?? pathToFileURL(join(import.meta.dirname, "../renderer/index.html"))).href;
  win.webContents.on("will-frame-navigate", (details) => {
    if (!allowsFrameNavigation(details, win.webContents.mainFrame, shellUrl)) details.preventDefault();
  });
  // Links opened from the page (a ⌘-click in the terminal) go to the browser or the mail app; no other scheme leaves the window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) runDetached("open_external", shell.openExternal(url));
    return { action: "deny" };
  });
  if (RENDERER_DEV_URL) runDetached("load_renderer", win.loadURL(RENDERER_DEV_URL));
  else runDetached("load_renderer", win.loadFile(join(import.meta.dirname, "../renderer/index.html")));
}

function openUrl(url: string): void {
  inbox.post(CHANNEL.openUrl, url);
}

/** A notification was clicked (components §13): the window comes up, or back, and opens its session. */
function openNotice(target: NoticeTarget): void {
  if (!main) createWindow();
  if (main?.isMinimized()) main.restore();
  main?.show();
  main?.focus();
  inbox.post(CHANNEL.openNotice, target);
}

function setNavigation(back: boolean, forward: boolean): void {
  const menu = Menu.getApplicationMenu();
  const previous = menu?.getMenuItemById("back");
  const next = menu?.getMenuItemById("forward");
  if (previous) previous.enabled = back;
  if (next) next.enabled = forward;
}

/**
 * The menu bar is the one place that lists shortcuts (the window never shows them). Its commands come
 * from the shortcut table and go to the renderer, which runs them the same way as the keys; the
 * window's own Close moves to ⇧⌘W because ⌘W closes the session (design/components.md §5).
 */
function setMenu(): void {
  const s = strings[app.getLocale().startsWith("zh") ? "zh" : "en"];
  const command = (label: string, name: Command): MenuItemConstructorOptions => {
    const keys = accelerator(name);
    return { label, ...(keys ? { accelerator: keys } : {}), click: () => main?.webContents.send(CHANNEL.command, name) };
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === "darwin"
        ? [
            {
              role: "appMenu" as const,
              submenu: [
                { role: "about" as const },
                { type: "separator" as const },
                command(`${s.settings.title}…`, "settings"),
                { type: "separator" as const },
                { role: "services" as const },
                { type: "separator" as const },
                { role: "hide" as const },
                { role: "hideOthers" as const },
                { role: "unhide" as const },
                { type: "separator" as const },
                { role: "quit" as const },
              ],
            },
          ]
        : []),
      {
        label: s.appMenu.session,
        submenu: [
          command(s.sidebar.new, "newSession"),
          command(s.sidebar.search, "search"),
          { type: "separator" },
          command(s.detail.chat, "chatFace"),
          command(s.detail.terminal, "terminalFace"),
          command(s.files.toggle, "files"),
          command(s.files.save, "saveFile"),
          { type: "separator" },
          command(s.detail.interrupt, "interrupt"),
          command(s.appMenu.closeSession, "closeSession"),
          // Elsewhere there is no app menu; settings sit at the end of the first menu.
          ...(process.platform === "darwin" ? [] : [{ type: "separator" as const }, command(s.settings.title, "settings")]),
        ],
      },
      { role: "editMenu" },
      {
        label: s.appMenu.view,
        submenu: [
          // The modules the rail switches (⌘1 to ⌘6); settings stay in the app menu (⌘,).
          command(s.nav.topics, "topicsModule"),
          command(s.nav.sessions, "sessionsModule"),
          command(s.nav.inbox, "inboxModule"),
          command(s.nav.tasks, "tasksModule"),
          command(s.nav.plugins, "pluginsModule"),
          command(s.nav.devices, "devicesModule"),
          { type: "separator" },
          command(s.appMenu.toggleSidebar, "toggleSidebar"),
          { ...command(s.detail.back, "back"), id: "back", enabled: false },
          { ...command(s.detail.forward, "forward"), id: "forward", enabled: false },
          { type: "separator" },
          command(s.appMenu.actualSize, "zoomReset"),
          { ...command(s.appMenu.zoomIn, "zoomIn"), accelerator: "CmdOrCtrl+Plus" },
          // ⌘= is the same key without ⇧; it works but is not listed.
          { ...command(s.appMenu.zoomIn, "zoomIn"), visible: false, acceleratorWorksWhenHidden: true },
          command(s.appMenu.zoomOut, "zoomOut"),
          { type: "separator" },
          { role: "reload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      {
        label: s.appMenu.window,
        submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { label: s.appMenu.closeWindow, accelerator: "Shift+CmdOrCtrl+W", role: "close" }],
      },
    ]),
  );
}

/**
 * The OS highlight color as #RRGGBB (getAccentColor gives RRGGBBAA), or null where there is none.
 * Switches use it, nothing else (design/foundations.md §Colors “Switches follow the system”).
 */
function accentColor(): string | null {
  try {
    const rgba = systemPreferences.getAccentColor();
    return /^[0-9a-f]{8}$/i.test(rgba) ? `#${rgba.slice(0, 6)}` : null;
  } catch {
    return null;
  }
}

/** Tell the window when the accent changes: macOS posts a distributed notification, Windows and Linux an event. */
function watchAccent(): void {
  const push = () => main?.webContents.send(CHANNEL.accentChanged, accentColor());
  if (process.platform === "darwin") systemPreferences.subscribeNotification("AppleColorPreferencesChangedNotification", push);
  else systemPreferences.on("accent-color-changed", push);
  // The same accent has a light and a dark variant.
  nativeTheme.on("updated", push);
}

async function handleIpc(): Promise<void> {
  ipcMain.on(CHANNEL.navigation, (event, back: unknown, forward: unknown) => {
    if (event.sender === main?.webContents && typeof back === "boolean" && typeof forward === "boolean") setNavigation(back, forward);
  });
  ipcMain.on(CHANNEL.zoom, (event, move: unknown) => {
    if (event.sender === main?.webContents && (move === "in" || move === "out" || move === "reset")) moveZoom(move);
  });
  ipcMain.on(CHANNEL.window, (event, action: WindowAction) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (action === "close") win.close();
    else if (action === "minimize") win.minimize();
    else if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle(CHANNEL.launchAtLogin, (_event, on: boolean) => {
    app.setLoginItemSettings({ openAtLogin: on });
  });
  ipcMain.handle(CHANNEL.accent, () => accentColor());
  updates = new AppUpdater({
    clock: systemClock,
    enabled: UPDATES_ENABLED && app.isPackaged && process.platform === "darwin" && process.arch === "arm64",
    installed: app.getVersion(),
    executable: process.execPath,
    userData: app.getPath("userData"),
    native: autoUpdater,
    emit: (state) => main?.webContents.send(CHANNEL.updateState, state),
  });
  handleUpdateIpc(ipcMain, updates, isAppPage);
  hub = await startHub(() => main, openNotice, updates);
  handleHubIpc(ipcMain, hub, isAppPage, {
    preview: async (name, write, wanted) => (main && process.platform === "darwin" ? preview.show(main, name, write, wanted) : false),
    chooseFile: async (name) => {
      if (!main) return;
      const result = await dialog.showSaveDialog(main, { defaultPath: name });
      return result.canceled ? undefined : result.filePath;
    },
    chooseFolder: async (start) => {
      if (!main) return;
      const result = await dialog.showOpenDialog(main, { properties: ["openDirectory"], ...(start !== undefined && { defaultPath: start }) });
      return result.canceled ? undefined : result.filePaths[0];
    },
    opening: openWith && {
      apps: (name) => openWith.apps(name),
      open: async (name, using, write, wanted) => (await openWith.open(name, using, write, wanted)) !== false,
      confirmPage: async (name) => {
        if (!main) return false;
        const s = strings[app.getLocale().startsWith("zh") ? "zh" : "en"].files;
        const { response } = await dialog.showMessageBox(main, {
          type: "warning",
          message: s.openPageTitle.replace("{name}", () => name),
          detail: s.openPageDetail,
          buttons: [s.openPageConfirm, s.cancel],
          defaultId: 1,
          cancelId: 1,
        });
        return response === 0;
      },
    },
  });
  // A default app changed in Finder shows the next time the window comes back to the front.
  app.on("browser-window-focus", () => openWith?.forget());
  // Waiting connections try at once, live ones check they still are.
  powerMonitor.on("resume", () => hub?.retryAll());
}

setDetachedErrorSink(logFailure);

// Only a packaged app registers the cove:// scheme with the system; a dev run must not take it over.
if (app.isPackaged) app.setAsDefaultProtocolClient(CONNECT_LINK_SCHEME);
app.on("open-url", (event, url) => {
  event.preventDefault();
  openUrl(url);
});

runDetached(
  "app_ready",
  app.whenReady().then(async () => {
    zoom = loadZoom();
    setMenu();
    await handleIpc();
    watchAccent();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }),
);

function stopServices(): void {
  idle.stop();
  updates?.stop();
  hub?.stop();
}

if (UPDATES_ENABLED) autoUpdater.on("before-quit-for-update", stopServices);
app.on("before-quit", stopServices);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
