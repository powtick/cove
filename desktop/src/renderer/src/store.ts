import { create, type StateCreator } from "zustand";
import { runDetached } from "../../shared/detached";
import { closeSessionOnHub, interruptOnHub, renameSessionOnHub } from "./data/actions";
import { resumeSessionOnHub } from "./data/lists-state";
import { live } from "./data/live";
import { keep } from "./data/peers";
import { applyCloseReconcile, isCloseConfirmed, reconcileClosings } from "./data/retain";
import { unscoped } from "./data/view";
import { domainFrom, entryBranch, fromRepo } from "./new-from";
import { activeJump, afterOpen, opening, openingTopic, unfolded } from "./opening";
import { currentPane, isShown, panesOf, withoutPanes, withPane } from "./panes";
import { recorder } from "./record";
import { hasBeside, sidebarOf, toggledSidebar, uncalled } from "./room";
import { registerForRestore, reimport } from "./sample-projects";
import { connected, freshState, initial, liveState, machineOf } from "./scenarios";
import { readPreferences, readScope, resolveLanguage, resolveTheme, SCOPE_KEY, SYSTEM_DARK, saveScope } from "./settings/preferences";
import {
  branchKey,
  closeSession,
  countedTopics,
  createSession,
  domainOfSession,
  hasChat,
  importProject,
  loadSnapshot,
  mainTarget,
  markSeen,
  renameSession,
  restoreSession,
  SIZE,
  STRINGS,
  scopeOf,
  setPhase,
  topicOfSession,
  withWorktree,
} from "./shared";
import { type ActionRecord, type Actions, SETTINGS_GROUPS, type SettingsGroup, type State, type Store, tierOf, withoutReader } from "./state";
import { topicActions } from "./topics/actions";

/*
 * The window's one store. Its shape is in state.ts and the sample it starts from in scenarios.ts;
 * what can change it is grouped here by what it is about: the chrome, the dev panel's preferences,
 * a session, and a session's life. Each group gets the same `set` and `get` as the store itself.
 */

export type { ActionRecord, Anchor, ConnectionScenario, Detail, Drawer, DrawerPage, Module, Reader, SettingsGroup, SidebarMode, Store, Tier, Width } from "./state";
export { ACCENTS, hasSidebar, SETTINGS_GROUPS, WIDTHS } from "./state";

type Part<T> = StateCreator<Store, [], [], T>;

function withoutClosing(closing: State["closing"], id: string): State["closing"] {
  if (!(id in closing)) return closing;
  const { [id]: _done, ...rest } = closing;
  return rest;
}

/** The domain filter's choice, and the device drawer of a domain it hides closed. */
function narrowed(s: State, scope: string | null): Partial<State> {
  const hidden = scope !== null && s.domain !== scope && s.drawer !== null && s.drawer.kind !== "joinDomain";
  return { scope, ...(hidden ? { drawer: null } : {}) };
}

/** The chrome: the rail and the sidebar, which module shows, the settings navigation, the domain. */
const chrome: Part<
  Pick<
    Actions,
    | "setHost"
    | "setWidth"
    | "measureFrame"
    | "setSidebar"
    | "setSidebarWidth"
    | "toggleSidebar"
    | "expandSidebar"
    | "setRailOpen"
    | "setSearchOpen"
    | "back"
    | "showList"
    | "setModule"
    | "openSettings"
    | "setSettingsGroup"
    | "openDrawer"
    | "openTask"
    | "startTask"
    | "setDomain"
    | "setScope"
    | "setRepo"
    | "setFirst"
    | "setConnection"
  >
> = (set, get) => ({
  setHost: (host) => set({ host }),
  setWidth: (width) => set({ width }),
  // Crossing into medium folds the sidebar away; crossing into wide brings it back.
  measureFrame: (frameWidth) =>
    set((s) => {
      if (s.frameWidth === frameWidth) return s;
      const tier = tierOf(frameWidth);
      return s.tier === tier ? { frameWidth } : { frameWidth, tier, sidebar: tier === "medium" ? "rail" : "docked", railOpen: false };
    }),
  setSidebar: (sidebar) => set((s) => (sidebarOf(s) === s.sidebar ? { sidebar } : { sidebarCalled: sidebar !== "rail" })),
  setSidebarWidth: (width) => set({ sidebarWidth: Math.round(Math.min(SIZE["sidebar-max"], Math.max(SIZE["sidebar-min"], width))) }),
  toggleSidebar: () => set((s) => (s.tier === "narrow" ? { railOpen: !s.railOpen } : toggledSidebar(s))),
  expandSidebar: () => set((s) => (sidebarOf(s) === s.sidebar ? { sidebar: s.tier === "medium" ? "overlay" : "docked" } : { sidebarCalled: true })),
  setRailOpen: (railOpen) => set({ railOpen }),
  setSearchOpen: (searchOpen) => set((s) => ({ searchOpen, query: searchOpen ? s.query : "" })),
  back: () => {
    const s = get();
    const jump = activeJump(s);
    const back = jump && ((jump.topic !== undefined && openingTopic(s, jump.topic, jump.from)) || opening(s, jump.from, "chat"));
    if (jump && back) {
      set({ ...back, trail: s.trail.slice(0, -1), retraced: jump, backTo: jump.anchor ? { id: jump.from, anchor: jump.anchor } : null });
      recorder(set)({ action: "open", session: jump.from, machine: machineOf(s.snap, jump.from), face: "chat" });
      return;
    }
    if (hasBeside(s)) return s.closeBeside();
    set(s.module === "settings" ? { settingsPage: "nav" } : { page: "list" });
  },
  showList: () => set({ page: "list" }),

  setModule: (module) => set((s) => ({ module, ...uncalled(s), railOpen: false })),
  openSettings: (group) =>
    set((s) => ({
      module: "settings",
      settingsGroup: group ?? s.settingsGroup,
      settingsPage: group ? "group" : "nav",
      ...uncalled(s),
      railOpen: false,
    })),
  setSettingsGroup: (settingsGroup) => set({ settingsGroup, settingsPage: "group" }),
  openDrawer: (drawer, domain) => set((s) => ({ module: "devices", drawer, ...uncalled(s), railOpen: false, ...(domain && s.snap.domains.some((d) => d.id === domain) ? { domain } : {}) })),
  startTask: (newTask) => set((s) => ({ module: "tasks", newTask, ...afterOpen(s) })),
  openTask: (task, domain) =>
    set((s) => ({
      ...(domain && domain !== s.domain && s.snap.domains.some((d) => d.id === domain) ? { domain, drawer: null } : {}),
      ...afterOpen(s),
      ...(task === null ? { page: "list" as const } : {}),
      module: "tasks",
      task,
      newTask: null,
    })),
  setDomain: (domain) => {
    const s = get();
    if (domain === s.domain || !s.snap.domains.some((d) => d.id === domain)) return;
    // A device drawer belongs to the domain it was opened in.
    set({ domain, drawer: null });
  },
  setScope: (scope) => {
    saveScope(localStorage, scope);
    set((s) => narrowed(s, scope));
  },
  setRepo: (repo) => set({ repo }),
  setFirst: (first) => set({ first }),
  setConnection: (connection) => set((s) => ({ connection, snap: connected(s.snap, s.dataset, s.lang, connection) })),
});

/** What the dev panel sets to look at the app under, and what the list itself remembers. */
const prefs: Part<Pick<Actions, "setTheme" | "setLang" | "setMarks" | "setPopup" | "setAccent" | "setDataset" | "setQuery" | "setCursor" | "setExpanded" | "setArchiveOpen">> = (set, get) => ({
  setTheme: (theme) => set({ theme }),
  // Changing the language keeps where you are (flows §Settings “changing the language”): the same session, branches, reader
  // and drafts. Only the sample is loaded again, in the other language (the product's data does not change).
  setLang: (lang) => {
    // The App's data is the hub's, in whatever language it was written: only the strings change.
    if (live) return set({ lang });
    const s = get();
    const next = freshState(s.dataset, lang, s.connection);
    const id = s.detail.kind === "session" ? s.detail.id : null;
    const fresh = connected(loadSnapshot(s.dataset, lang), s.dataset, lang, s.connection);
    if (id && !fresh.sessions.some((x) => x.id === id) && !fresh.archived.some((x) => x.id === id)) return set(next);
    set({
      ...next,
      snap: id ? markSeen(fresh, id) : fresh,
      detail: s.detail,
      topicPage: s.topicPage,
      topicViews: s.topicViews,
      cursor: s.cursor,
      expanded: s.expanded,
      archiveOpen: s.archiveOpen,
      page: s.page,
      listOffset: s.listOffset,
      readers: s.readers,
      domain: s.domain,
      drawer: s.drawer,
      task: s.task,
      newTask: s.newTask,
      trail: s.trail,
    });
  },
  setMarks: (marks) => set({ marks }),
  setPopup: (popup) => set({ popup }),
  setAccent: (accent) => set({ accent }),
  setDataset: (dataset) => set(freshState(dataset, get().lang, get().connection)),

  setQuery: (query) => set({ query }),
  setCursor: (cursor) => set({ cursor }),
  setExpanded: (key, open) => set((s) => ({ expanded: { ...s.expanded, [key]: open } })),
  setArchiveOpen: (archiveOpen) => set({ archiveOpen }),
});

/** An archived session past the archive's pages goes into the archive list, so it can open. */
function fetched({ snap }: Pick<State, "snap">, id: string): void {
  if (live && !snap.archived.some((x) => x.id === id) && !snap.sessions.some((x) => x.id === id)) keep(id);
}

/** How many times the new-session page has been opened: each opening starts it over. */
let newSeq = 0;

/** A session: opening it, starting one, sending to it, answering what it waits on. */
const sessions: Part<Pick<Actions, "openSession" | "jump" | "arrived" | "send" | "answer" | "openReader" | "closeReader" | "queue" | "steer" | "interrupt" | "setFace">> = (set, get) => {
  const record = recorder(set);
  return {
    openSession: (id, face = "chat") => {
      const s = get();
      const next = opening(s, id, face);
      if (!next) return;
      set({ ...next, trail: [], retraced: null, backTo: null });
      record({ action: "open", session: id, machine: machineOf(s.snap, id), face });
    },
    jump: (to, anchor) => {
      const s = get();
      const from = currentPane(s)?.id;
      if (!from || from === to) return;
      const top = activeJump(s);
      // The session just come from (a created session's first letter names its creator): that is going back.
      if (top?.from === to) return get().back();
      // An archived session past the archive's pages: into the archive list first, so it can open there.
      fetched(s, to);
      const now = get();
      // A session of the topic on screen opens next to its main one; so does any session named beside the graph, the inbox or an automation.
      const topic = s.module === "topics" && s.topicPage.kind === "topic" ? s.topicPage.id : undefined;
      if (s.module === "inbox" || s.module === "tasks" || (s.module === "topics" && (topic === undefined || topicOfSession(now.snap, to)?.id === topic))) return s.openBeside(to);
      const next = opening(now, to, "chat");
      if (!next) return;
      set({ ...next, trail: [...(top ? now.trail : []), { from, to, anchor, topic }], retraced: null, backTo: null });
      record({ action: "open", session: to, machine: machineOf(now.snap, to), face: "chat" });
    },
    arrived: () => set({ backTo: null }),
    send: (id) => record({ action: "send", session: id, machine: machineOf(get().snap, id) }),
    answer: (id, choice, receipt, next, values) => {
      const s = get();
      const snap = setPhase(s.snap, id, next);
      set({
        snap: next === "stopped" && isShown(s, id) ? markSeen(snap, id) : snap,
        receipts: { ...s.receipts, [id]: [...(s.receipts[id] ?? []), receipt] },
        readers: s.readers[id]?.kind === "plan" ? withoutReader(s.readers, id) : s.readers,
      });
      record({ action: "answer", session: id, machine: machineOf(s.snap, id), choice, ...(values ? { values } : {}) });
    },
    openReader: (reader) => set((s) => ({ readers: { ...s.readers, [reader.id]: reader } })),
    closeReader: (id) => set((s) => ({ readers: withoutReader(s.readers, id) })),
    queue: (id) => record({ action: "queue", session: id, machine: machineOf(get().snap, id) }),
    steer: (id) => record({ action: "steer", session: id, machine: machineOf(get().snap, id) }),
    // The sample's own interrupt (“Interrupting”, then the hub's answer) is detail/extras.ts's; here it is sent.
    interrupt: (id) => {
      if (live && unscoped(id)) runDetached("session.interrupt", interruptOnHub(id));
      record({ action: "interrupt", session: id, machine: machineOf(get().snap, id) });
    },
    setFace: (id, face) => {
      const s = get();
      const { detail, snap } = s;
      if (panesOf(s).find((pane) => pane.id === id)?.face === face) return;
      if (s.module !== "sessions") set({ topicViews: withPane(s, id, (pane) => ({ ...pane, face })) });
      else if (detail.kind === "session" && detail.id === id) set({ detail: { ...detail, face } });
      else return;
      record({ action: "open", session: id, machine: machineOf(snap, id), face });
    },
  };
};

/** Starting a session: the new-session page, making the session (and its new worktree), importing a project for it. */
const starting: Part<Pick<Actions, "newSession" | "create" | "importProject">> = (set, get) => {
  const record = recorder(set);
  return {
    newSession: (row) => {
      const from = row ?? fromRepo(get().snap, get().repo);
      const branch = entryBranch(get().snap, from);
      // From a row the page starts in that row's domain, as from the picked repository; else in the filtered one, or the one the window works in.
      const domain = from ? domainFrom(get().snap, from) : scopeOf(get().snap.domains, get().scope);
      newSeq += 1;
      set((s) => ({ ...afterOpen(s), module: "sessions", detail: { kind: "new", from, seq: newSeq }, ...(domain && domain !== s.domain ? { domain, drawer: null } : {}) }));
      record({ action: "new", ...(branch ? { branch } : {}) });
    },
    create: (target, prompt, selection) => {
      const s = get();
      const taken = new Set([...s.snap.sessions, ...s.snap.archived].map((x) => x.id));
      let n = taken.size + 1;
      while (taken.has(`n${n}`)) n += 1;
      const id = `n${n}`;
      // The prompt's first line names the session; a shell started without a first command is “Terminal”.
      const title = prompt.trim().split("\n")[0]?.slice(0, 80) || STRINGS[s.lang].agent.shell;
      const face = hasChat(target.agent) ? "chat" : "terminal";
      const { fresh, ...place } = target;
      const snap = createSession(fresh ? withWorktree(s.snap, { ...place, fresh }) : s.snap, { id, ...place, title });
      // The window works in the domain it made the session in.
      const domain = domainOfSession(snap, id);
      set({
        snap,
        detail: { kind: "session", id, face },
        cursor: `s:${id}`,
        // The rows above it unfold, as opening any session does (components §1 “Folds”).
        expanded: unfolded(s, snap, id),
        ...(domain && domain !== s.domain ? { domain, drawer: null } : {}),
      });
      record({
        action: "create",
        ...selection,
        session: id,
        machine: target.machine,
        branch: branchKey(target),
        agent: target.agent,
        title,
        ...(fresh ? { new_worktree: fresh } : {}),
      });
      return id;
    },
    importProject: (machine, path, git) => {
      const saved = reimport(get().snap, machine, path);
      const made = saved ? { snap: saved.snap, target: mainTarget(saved.snap, saved.project) } : importProject(get().snap, machine, path, git);
      set({ snap: made.snap });
      record({ action: "import_project", machine, path });
      return made.target;
    },
  };
};

/** A session's life: its name, closing and restoring it, and the hub events the dev panel fakes. */
const lifecycle: Part<Pick<Actions, "startRename" | "commitRename" | "cancelRename" | "close" | "restore" | "history" | "copyId" | "simulate">> = (set, get) => {
  const record = recorder(set);
  return {
    startRename: (id) => {
      set({ renaming: id });
    },
    commitRename: (id, title) => {
      const s = get();
      if (s.renaming !== id) return;
      const old = s.snap.sessions.find((x) => x.id === id)?.title;
      const next = title.trim();
      set({ renaming: null });
      if (!next || next === old) return;
      if (live && unscoped(id)) {
        runDetached("session.rename", renameSessionOnHub(id, next));
        record({ action: "rename", session: id, machine: machineOf(s.snap, id), title: next });
        return;
      }
      set({ snap: renameSession(get().snap, id, next) });
      record({ action: "rename", session: id, machine: machineOf(s.snap, id), title: next });
    },
    cancelRename: () => {
      if (get().renaming === null) return;
      set({ renaming: null });
    },

    close: (id) => {
      const s = get();
      if (!s.snap.sessions.some((x) => x.id === id)) return;
      const machine = machineOf(s.snap, id);
      const open = s.detail.kind === "session" && s.detail.id === id;
      if (live && unscoped(id)) {
        if (s.closing[id]) return;
        set((cur) => ({ closing: { ...cur.closing, [id]: true } }));
        runDetached(
          "session.close",
          closeSessionOnHub(id, {
            isStillClosing: () => !!get().closing[id],
            onFailed: () => set((cur) => ({ closing: withoutClosing(cur.closing, id) })),
            onReconciledDone: () => {
              set((current) => {
                const hub = live?.store.getState();
                if (hub && isCloseConfirmed(hub, current.snap, id)) {
                  const patch = reconcileClosings({ ...current, closing: { ...current.closing, [id]: true } }, hub, current.snap);
                  return applyCloseReconcile(patch);
                }
                // Keep closing armed even if the list is temporarily empty during a reset/relist.
                return { closing: { ...current.closing, [id]: true } };
              });
            },
          }).then((outcome) => {
            // Keep detail and selection until the session list confirms archiving (`data/screens.ts`).
            switch (outcome) {
              case "accepted":
              case "failed":
              case "unknown":
                return;
              case "skipped":
                set((cur) => ({ closing: withoutClosing(cur.closing, id) }));
            }
          }),
        );
        record({ action: "close", session: id, machine });
        return;
      }
      set({
        snap: closeSession(s.snap, id),
        topicViews: withoutPanes(s.topicViews, (gone) => gone === id),
        detail: open ? { kind: "empty" } : s.detail,
        page: open ? "list" : s.page,
        readers: withoutReader(s.readers, id),
        cursor: s.cursor === `s:${id}` ? null : s.cursor,
      });
      record({ action: "close", session: id, machine });
    },
    restore: (id, branch) => {
      const s = get();
      if (live && unscoped(id)) {
        const location: "main" | "new_branch" | undefined = branch === "main" || branch === "new_branch" ? branch : undefined;
        runDetached(
          "session.resume",
          resumeSessionOnHub(id, location ? { location } : {}).then((res) => {
            if (!res.ok && res.locationRequired !== undefined) get().openFrom(id);
          }),
        );
        record({ action: "restore", session: id, machine: machineOf(s.snap, id), ...(branch ? { branch } : {}) });
        return;
      }
      set({ snap: countedTopics(restoreSession(registerForRestore(s.snap, id), id, branch ? { branch } : {})), cursor: `s:${id}` });
      record({ action: "restore", session: id, machine: machineOf(s.snap, id), ...(branch ? { branch } : {}) });
    },
    history: (kind, id, turn, files) => record({ action: kind, session: id, machine: machineOf(get().snap, id), turn, ...(files ? { files } : {}) }),
    copyId: (id) => {
      const rawId = unscoped(id)?.id ?? id;
      runDetached("copy_session_id", navigator.clipboard?.writeText(rawId));
      record({ action: "copy_id", session: id, machine: machineOf(get().snap, id) });
    },
    // A session that finishes while it is on screen has been seen: it goes straight to idle.
    simulate: (id, phase) =>
      set((s) => {
        const snap = setPhase(s.snap, id, phase);
        return { snap: phase === "stopped" && isShown(s, id) ? markSeen(snap, id) : snap };
      }),
  };
};

export const useStore = create<Store>()((set, get, api) => {
  const start = initial();
  if (live) {
    const { appearance, language } = readPreferences(localStorage);
    start.theme = resolveTheme(appearance, matchMedia(SYSTEM_DARK).matches);
    start.lang = resolveLanguage(language, navigator.language);
  }
  const q = new URLSearchParams(location.search);
  const group = q.get("group");
  const width = typeof start.width === "number" ? Math.min(start.width, window.innerWidth) : window.innerWidth;
  return {
    ...start,
    ...(live ? { ...liveState(start.lang), first: false, module: q.has("module") ? start.module : ("topics" as const) } : freshState(start.dataset, start.lang, start.connection)),
    sidebarWidth: SIZE.sidebar,
    sidebarCalled: false,
    besideWidth: null,
    besideFocus: false,
    renamingTopic: null,
    frameWidth: width,
    tier: tierOf(width),
    sidebar: tierOf(width) === "medium" ? "rail" : "docked",
    railOpen: false,
    searchOpen: false,
    settingsGroup: (SETTINGS_GROUPS as readonly string[]).includes(group ?? "") ? (group as SettingsGroup) : "general",
    settingsPage: q.has("group") ? "group" : "nav",
    log: [],
    scope: readScope(localStorage),
    repo: null,
    ...chrome(set, get, api),
    ...prefs(set, get, api),
    ...sessions(set, get, api),
    ...topicActions(set, get),
    ...starting(set, get, api),
    ...lifecycle(set, get, api),
  };
});

// Another window of this app changed the domain filter: follow it.
window.addEventListener("storage", (e) => {
  if (e.key === SCOPE_KEY) useStore.setState((s) => narrowed(s, readScope(localStorage)));
});

/** One request a module outside this store would send to the hub, into the same log (the device module's). */
export function recordAction(r: ActionRecord): void {
  useStore.setState((s) => ({ log: [...s.log, r] }));
}
