import { useEffect } from "react";
import { canInterruptOnHub } from "./data/actions";
import { live } from "./data/live";
import { unscoped } from "./data/view";
import { problemOf } from "./detail/connection";
import { useExtras } from "./detail/extras";
import { findInTerminal } from "./detail/TerminalFind";
import { drawerBack } from "./devices/navigation";
import { leaveEvent, useEventPanel } from "./events/panel";
import { isEnlarged, restoreEnlarged } from "./files/enlarge";
import { panelKey } from "./files/home";
import { canCheckOrSave, panelOf, saveFile, togglePanel } from "./files/store";
import { backFromFile, openDecision } from "./inbox/store";
import { moduleOn } from "./nav/modules";
import { canGoBack, forward, watchNavigation } from "./navigation";
import { activeJump } from "./opening";
import { currentPane } from "./panes";
import { currentPlatform } from "./platform";
import { usePluginPages } from "./plugins/store";
import { hasBeside, sidebarOf } from "./room";
import { attentionOf, hasChat, type Session } from "./shared";
import { type Command, commandOf } from "./shortcuts";
import { SEARCH_ID } from "./sidebar/SearchRow";
import { TREE_ID } from "./sidebar/SessionTree";
import { hasSidebar, type Store, useStore } from "./store";

const focusSoon = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/** Something modal is up (a menu, a dialog, a confirmation): it owns Esc and the keyboard. */
const modalOpen = () => document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]') !== null;

/**
 * In the desktop app a shortcut can arrive twice, as the key press and as the menu bar's command
 * (which one wins depends on the OS); the second within a moment is the same press.
 */
let last = { command: "", at: -Infinity, menu: false };
const SAME_PRESS_MS = 100;

/** What an enlarged file panel or attachment covers (files.md §1): the conversation, the terminal and the sidebar take no command. */
const COVERED: ReadonlySet<Command> = new Set(["search", "closeSession", "interrupt", "toggleSidebar", "chatFace", "terminalFace"]);

function runOnce(command: Command, menu = false): boolean {
  // Not a press at all while covered: the next one, once restored, is not taken for its repeat.
  if (COVERED.has(command) && isEnlarged()) return false;
  const at = performance.now();
  const navigation = command === "back" || command === "forward";
  if (last.command === command && at - last.at < SAME_PRESS_MS && (!navigation || last.menu !== menu)) return true;
  last = { command, at, menu };
  return run(command);
}

/**
 * Search: the sessions module with its list showing and the sidebar out, then the cursor in the search
 * field. In a terminal that has the focus it finds in the terminal instead.
 */
function search(s: Store): boolean {
  if (findInTerminal()) return true;
  if (s.module !== "sessions") s.setModule("sessions");
  // Over to the list, not Back: the session on screen stays, so does the way back from it.
  if (s.tier === "narrow" && s.page === "detail") s.showList();
  if (s.tier !== "narrow" && sidebarOf(s) === "rail") s.expandSidebar();
  s.setSearchOpen(true);
  focusSoon(SEARCH_ID);
  return true;
}

/** Close Session: only the live session on screen; ignore repeats while its close is in progress. */
function closeSession(s: Store): boolean {
  const session = visibleLiveSession(s);
  if (!session) return false;
  if (!s.closing[session.id]) s.close(session.id);
  return true;
}

/**
 * Interrupt (flows “Key handling”, session-level): the turn of the session on screen, while it works, its device is in
 * reach and the stop button shows. Pressed again while it is being interrupted, nothing more is sent.
 */
function interrupt(s: Store): boolean {
  const session = visibleLiveSession(s);
  if (!session || attentionOf(session) !== "working" || problemOf(s.snap, session.machine)) return false;
  if (!live || !unscoped(session.id)) useExtras.getState().interrupt(session);
  else if (canInterruptOnHub(session.id)) s.interrupt(session.id);
  else return false;
  return true;
}

/** The conversation or the terminal: only a live session whose agent has a conversation has two faces. */
function showFace(s: Store, face: "chat" | "terminal"): boolean {
  const session = visibleLiveSession(s);
  if (!session || !hasChat(session.agent)) return false;
  s.setFace(session.id, face);
  return true;
}

/** The session the keyboard works on, while it is live. One behind another module or the narrow list is not on screen. */
function visibleLiveSession(s: Store): Session | undefined {
  const pane = s.first ? undefined : currentPane(s);
  return pane && s.snap.sessions.find((x) => x.id === pane.id);
}

/** file panel (⌥⌘B): toggle the file panel of the session on screen. */
function files(s: Store): boolean {
  const session = visibleLiveSession(s);
  if (!session) return false;
  togglePanel(session.id);
  return true;
}

/** Save File (⌘S): save changes or check an outstanding receipt in the open panel. */
function save(s: Store): boolean {
  const pane = s.first ? undefined : currentPane(s);
  if (!pane) return false;
  const key = panelKey(s, pane.id);
  if (key === pane.id && !visibleLiveSession(s)) return false;
  const p = panelOf(key);
  if (!p?.open || !canCheckOrSave(p.file)) return false;
  saveFile(key);
  return true;
}

/**
 * Back: the device module's drawer goes back a layer (the first closes it), the inbox's from a session to the card it was
 * opened from, an automation's page to the list; back to the session a letter or a
 * creation row was followed from (flows §10); in the narrow tier the session page gives way to the list, a
 * settings group to the groups. Modules have no back between them.
 */
function back(s: Store): boolean {
  if (!canGoBack(s)) return false;
  if (s.module === "devices") return drawerBack();
  if (leaveEvent()) return true;
  if (s.module === "plugins" && !hasBeside(s)) {
    usePluginPages.getState().show(null);
    return true;
  }
  if (s.module === "inbox" && !hasBeside(s)) {
    if (backFromFile()) return true;
    openDecision(undefined);
    return true;
  }
  const toList = s.module === "sessions" && !activeJump(s);
  s.back();
  if (toList) focusSoon(TREE_ID);
  return true;
}

/** What each command in the shortcut table does. False: it does not apply right now, so the key press is left alone. */
const COMMANDS: Record<Command, (s: Store) => boolean> = {
  zoomIn: () => {
    currentPlatform().moveZoom("in");
    return true;
  },
  zoomOut: () => {
    currentPlatform().moveZoom("out");
    return true;
  },
  zoomReset: () => {
    currentPlatform().moveZoom("reset");
    return true;
  },
  newSession: (s) => {
    s.newSession(null);
    return true;
  },
  search,
  closeSession,
  interrupt,
  toggleSidebar: (s) => {
    if (!hasSidebar(s.module)) return false;
    s.toggleSidebar();
    return true;
  },
  topicsModule: (s) => {
    if (!moduleOn("topics")) return false;
    s.setModule("topics");
    return true;
  },
  sessionsModule: (s) => {
    s.setModule("sessions");
    return true;
  },
  inboxModule: (s) => {
    if (!moduleOn("inbox")) return false;
    s.setModule("inbox");
    return true;
  },
  tasksModule: (s) => {
    if (!moduleOn("automations")) return false;
    s.setModule("tasks");
    return true;
  },
  pluginsModule: (s) => {
    if (!moduleOn("plugins")) return false;
    s.setModule("plugins");
    return true;
  },
  devicesModule: (s) => {
    s.setModule("devices");
    return true;
  },
  chatFace: (s) => showFace(s, "chat"),
  terminalFace: (s) => showFace(s, "terminal"),
  files,
  saveFile: save,
  settings: (s) => {
    if (s.module !== "settings") s.openSettings();
    return true;
  },
  back,
  forward,
};

function run(command: Command): boolean {
  return COMMANDS[command](useStore.getState());
}

/** Esc outside a text box: the overlay sidebar goes away first, then the rail, then it is a Back (the device drawer's layers among them). */
function onEscape(): boolean {
  const s = useStore.getState();
  if (sidebarOf(s) === "overlay") {
    s.setSidebar("rail");
    return true;
  }
  if (s.tier === "narrow" && s.railOpen) {
    s.setRailOpen(false);
    return true;
  }
  if (s.module === "settings" || !hasSidebar(s.module) || hasBeside(s) || useEventPanel.getState().open[s.module] || (s.tier === "narrow" && s.page === "detail")) return run("back");
  return false;
}

/** One window-wide key: a shortcut from the table, else Esc. True when it was taken. */
function onWindowKey(e: KeyboardEvent): boolean {
  const command = commandOf(e, currentPlatform());
  if (command) return runOnce(command) || command === "back" || command === "forward";
  if (e.key !== "Escape" || e.isComposing) return false;
  const target = e.target as HTMLElement | null;
  // A text box's Esc is its own; the terminal's goes to the PTY (flows “Key handling”).
  if (target?.closest("input:not([type=radio], [type=checkbox]), textarea, .xterm")) return false;
  // An enlarged file panel or attachment goes back beside the conversation, from its tree or editor too.
  if (restoreEnlarged()) return true;
  if (useStore.getState().module === "inbox" && !hasBeside(useStore.getState()) && backFromFile()) return true;
  // Otherwise the file panel's tree and editor keep theirs.
  if (target?.closest(".cm-editor, [data-file-tree]")) return false;
  return onEscape();
}

/** Window-wide shortcuts from the shortcut table, and Esc to put away the overlay sidebar or go back. */
export function useGlobalKeys() {
  useEffect(() => {
    // Capture whether a menu was open before Base UI closes and unmounts it on the same Esc press.
    let hadModal = false;
    const offNavigation = watchNavigation();
    const onCapture = () => {
      hadModal = modalOpen();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || modalOpen() || hadModal) return;
      if (onWindowKey(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onKey);
    const offMenu = currentPlatform().onCommand((command) => {
      if (!modalOpen()) runOnce(command, true);
    });
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onKey);
      offMenu();
      offNavigation();
    };
  }, []);
}
