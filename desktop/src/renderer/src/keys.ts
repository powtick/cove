import { useEffect } from "react";
import { canInterruptOnHub } from "./data/actions";
import { live } from "./data/live";
import { unscoped } from "./data/view";
import { problemOf } from "./detail/connection";
import { useExtras } from "./detail/extras";
import { findInTerminal } from "./detail/TerminalFind";
import { drawerBack } from "./devices/navigation";
import { canCheckOrSave, panelOf, saveFile, togglePanel } from "./files/store";
import { canGoBack, forward, watchNavigation } from "./navigation";
import { activeJump } from "./opening";
import { currentPlatform } from "./platform";
import { attentionOf, domainAt, hasChat, isMultiDomain } from "./shared";
import { type Command, commandOf, domainKeyOf } from "./shortcuts";
import { SEARCH_ID } from "./sidebar/SearchRow";
import { TREE_ID } from "./sidebar/SessionTree";
import { type Store, useStore } from "./store";

const focusSoon = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/** Something modal is up (a menu, a dialog, a confirmation): it owns Esc and the keyboard. */
const modalOpen = () => document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]') !== null;

/**
 * In the desktop app a shortcut can arrive twice, as the key press and as the menu bar's command
 * (which one wins depends on the OS); the second within a moment is the same press.
 */
let last = { command: "", at: -Infinity, menu: false };
const SAME_PRESS_MS = 100;

function runOnce(command: Command, menu = false): boolean {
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
  if (s.tier !== "narrow" && s.sidebar === "rail") s.expandSidebar();
  s.setSearchOpen(true);
  focusSoon(SEARCH_ID);
  return true;
}

/** Close Session: only a live session can be closed; an archived one is already closed. */
function closeSession(s: Store): boolean {
  if (s.detail.kind !== "session") return false;
  if (!s.snap.sessions.some((x) => s.detail.kind === "session" && x.id === s.detail.id)) return false;
  s.close(s.detail.id);
  return true;
}

/**
 * Interrupt (flows “Key handling”, session-level): the turn of the session on screen, while it works, its device is in
 * reach and the stop button shows. Pressed again while it is being interrupted, nothing more is sent.
 */
function interrupt(s: Store): boolean {
  const d = s.detail;
  if (d.kind !== "session" || (s.tier === "narrow" && s.page !== "detail")) return false;
  const session = s.snap.sessions.find((x) => x.id === d.id);
  if (!session || attentionOf(session) !== "working" || problemOf(s.snap, session.machine)) return false;
  if (!live || !unscoped(session.id)) useExtras.getState().interrupt(session);
  else if (canInterruptOnHub(session.id)) s.interrupt(session.id);
  else return false;
  return true;
}

/** The conversation or the terminal: only a live session whose agent has a conversation has two faces. */
function showFace(s: Store, face: "chat" | "terminal"): boolean {
  const d = s.detail;
  if (d.kind !== "session") return false;
  const live = s.snap.sessions.find((x) => x.id === d.id);
  if (!live || !hasChat(live.agent)) return false;
  s.setFace(face);
  return true;
}

/** The selected session can remain in state behind another module or the narrow list. */
function visibleFileSession(s: Store): string | null {
  const d = s.detail;
  if (s.first || s.module !== "sessions" || d.kind !== "session" || (s.tier === "narrow" && s.page !== "detail")) return null;
  return s.snap.sessions.some((x) => x.id === d.id) ? d.id : null;
}

/** file panel (⌥⌘B): toggle the file panel of the session on screen. */
function files(s: Store): boolean {
  const id = visibleFileSession(s);
  if (id === null) return false;
  togglePanel(id);
  return true;
}

/** Save File (⌘S): save changes or check an outstanding receipt in the open panel. */
function save(s: Store): boolean {
  const id = visibleFileSession(s);
  if (id === null) return false;
  const p = panelOf(id);
  if (!p?.open || !canCheckOrSave(p.file)) return false;
  saveFile(id);
  return true;
}

/**
 * Back: the device module's drawer goes back a layer (the first closes it); back to the session a letter or a
 * creation row was followed from (flows §10); in the narrow tier the session page gives way to the list, a
 * settings group to the groups. Modules have no back between them.
 */
function back(s: Store): boolean {
  if (!canGoBack(s)) return false;
  if (s.module === "devices") return drawerBack();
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
  // The device module has no sidebar to fold (modules §1).
  toggleSidebar: (s) => {
    if (s.module === "devices") return false;
    s.toggleSidebar();
    return true;
  },
  sessionsModule: (s) => {
    s.setModule("sessions");
    return true;
  },
  tasksModule: (s) => {
    s.setModule("tasks");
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
  if (s.tier === "medium" && s.sidebar === "overlay") {
    s.setSidebar("rail");
    return true;
  }
  if (s.tier === "narrow" && s.railOpen) {
    s.setRailOpen(false);
    return true;
  }
  if (s.module === "settings" || s.module === "devices" || (s.tier === "narrow" && s.page === "detail")) return run("back");
  return false;
}

/** ⌃⌘N: straight to the n-th domain, with two domains or more without opening the menu. */
function switchDomain(n: number): boolean {
  const s = useStore.getState();
  const id = isMultiDomain(s.snap) ? domainAt(s.snap, n) : null;
  if (!id || id === s.domain) return false;
  s.setDomain(id);
  return true;
}

/** One window-wide key: ⌃⌘N to a domain, else a shortcut from the table, else Esc. True when it was taken. */
function onWindowKey(e: KeyboardEvent): boolean {
  const n = domainKeyOf(e, currentPlatform().os);
  if (n !== null) return switchDomain(n);
  const command = commandOf(e, currentPlatform());
  if (command) return runOnce(command) || command === "back" || command === "forward";
  if (e.key !== "Escape") return false;
  const target = e.target as HTMLElement | null;
  // A text box's Esc is its own; the terminal's goes to the PTY; the file panel's tree and editor keep theirs (flows “Key handling”).
  if (target?.closest("input, textarea, .xterm, .cm-editor, [data-file-tree]")) return false;
  return onEscape();
}

/** Window-wide shortcuts from the shortcut table, ⌃⌘1–⌃⌘9 for the domains, and Esc to put away the overlay sidebar or go back. */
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
