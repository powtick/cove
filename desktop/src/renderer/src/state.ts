import type { OpParams } from "@cove/backend/ops";
import type { Attachment } from "./conversation";
import type { Agent, Dataset, Lang, MarkStyle, Fresh as NewWorktree, Phase, Rule, Snapshot, Target, Theme } from "./shared";
import { BREAKPOINT } from "./shared";

/*
 * The window's whole state and everything that may change it: the shape only, so that the store
 * (store.ts) and every part of it read the same contract. The app imports these through store.ts.
 */

/** The panel on the chat face, replacing the conversation if they cannot fit side by side. An attachment can be enlarged over the whole window (files.md §1). */
export type Reader = { kind: "plan"; id: string; anchor?: string } | { kind: "agent"; id: string; agent: string } | { kind: "attachment"; id: string; attachment: Attachment; enlarged?: boolean };

/**
 * Where “New Session” was started from (components §11 “Defaults”): a branch row, a project's title, a session's “New Session Here”;
 * null: the sidebar's “New Session” or ⌘N, which start in the repository the session list is about, if one is picked. `agent`: the agent it starts with (Terminal, when “Open Terminal Here” could not start one).
 */
export type NewFrom =
  | { kind: "branch"; key: string; agent?: Agent | undefined }
  | { kind: "project"; machine: string; repo: string; project?: string | undefined; agent?: Agent | undefined }
  | { kind: "session"; id: string };

export type Face = "chat" | "terminal";

/** A session on a page, and which of its faces is up. */
export interface Pane {
  readonly id: string;
  readonly face: Face;
}

/** `seq`: one more each time the page is opened, so opening it again starts it over. */
export type Detail = { kind: "empty" } | { kind: "session"; id: string; face: Face } | { kind: "new"; from: NewFrom | null; seq: number };

/**
 * What the topics page shows (topics §3): a topic, its main session in the middle; the relation graph; the page a topic
 * is started on, at the place of the session looked at last (`last`); the page its next main session is started on; or
 * nothing, with no topic to show. `seq` as in `Detail`.
 */
export type TopicPage =
  | { readonly kind: "topic"; readonly id: string }
  | { readonly kind: "graph" }
  | { readonly kind: "new"; readonly last: string | null; readonly seq: number }
  | { readonly kind: "replace"; readonly id: string; readonly seq: number }
  | { readonly kind: "none" };

/** What a topic (or a page of its own kind, under the keys below) keeps while another page is up: its main session's face, and the session in its drawer. */
export interface TopicView {
  readonly face: Face;
  readonly beside: Pane | null;
}

/** The relation graph's key among the topics' views. */
export const GRAPH = "graph";
/** The inbox's and the automations page's: no session stands in their middle, one can be in their drawer. */
export const INBOX = "inbox";
export const TASKS = "tasks";

/** Where a new automation goes, and what it starts from, picked among the examples. */
export interface NewTask {
  readonly domain: string;
  readonly event?: { plugin: string; types: string[]; name: string; prompt: string };
  readonly example?: { readonly name: string; readonly rule: Rule; readonly prompt: string };
}

/** A place in a conversation to come back to: the row clicked (its `data-anchor`) and how far below the top of the view it was. */
export interface Anchor {
  key: string;
  top: number;
}

/** A session opened from a letter or a creation row (flows §10): Back goes back to `from`, where `anchor` was. `topic`: `from` was read on that topic's page. */
export interface Jump {
  from: string;
  to: string;
  topic?: string | undefined;
  anchor: Anchor | null;
}

/** One record per request the app would send to the hub (checked by design/checks/regress.py). */
export interface ActionRecord {
  action:
    | "open"
    | "item/content"
    | "rename"
    | "close"
    | "restore"
    | "copy_id"
    | "new"
    | "create"
    | "send"
    | "queue"
    | "steer"
    | "interrupt"
    | "answer"
    | "rewind"
    | "fork"
    | "resend"
    | "delete_unsent"
    | "import_project"
    // The topics page's, named after their hub operation.
    | `topic/${string}`
    | "move_project"
    | "remove_project"
    // The device module's (modules §4), named after their hub operation.
    | "domain/rename"
    | "domain/set_logo"
    | "device/rename"
    | "node/create_join"
    | "client/create_pairing"
    | "backup/run"
    | "update/check"
    | "update/start"
    | "update/retry"
    | "agent/install"
    | "agent/update"
    | "agent/login"
    | "hub/leave"
    | "node/remove"
    | "client/revoke"
    | "provider/create"
    | "provider/update"
    | "provider/remove"
    | "model/create"
    | "model/update"
    | "model/remove"
    // The inbox's marks (design/inbox.md), named after their hub operation.
    | `inbox/${string}`
    // The plugin pages' (modules §6), named after their hub operation.
    | `plugin/${string}`
    // The file panel's (design/files.md, flows §20), named after their node operation.
    | "fs/list"
    | "fs/read"
    | "fs/write"
    | "fs/trash"
    | "fs/download"
    | "fs/watch"
    | "fs/unwatch"
    | "fs/git_status"
    | "fs/git_diff"
    | "fs/search";
  session?: string;
  machine?: string;
  branch?: string;
  face?: "chat" | "terminal";
  title?: string;
  agent?: Agent;
  /** answer: what was chosen (allow_once, allow_always, deny, an option, approve, send_back). */
  choice?: string;
  /** create: the worktree made with the session (components §11 New Worktree). */
  new_worktree?: NewWorktree;
  workspace?: string;
  before?: string;
  item?: string;
  field?: string;
  offset?: number;
  /** import_project: the folder imported; fs/*: the file or folder. */
  path?: string;
  /** fs/write: the version the text was read at (null: a new file). */
  base_version?: string | null;
  /** fs/search: what was typed after `@`. */
  query?: string;
  /** rewind, fork: the last turn kept. */
  turn?: number;
  /** rewind: whether the files go back too (only agents that can restore files offer it). */
  files?: "restore" | "keep";
  /** answer to a form: the values sent, secrets masked. */
  values?: Record<string, unknown>;
  /** The device module's: which domain, and a new name. */
  domain?: string;
  name?: string;
  /** The model services' (modules §4“Model Services”): which provider, which of its models. */
  provider?: string;
  /** The plugin pages': which plugin. */
  plugin?: string;
  topic?: string;
  repos?: import("@cove/backend/ops").TopicRepoInput[];
  place?: Target;
  version?: number;
  replaces?: string;
  /** The inbox's: which entry, and up to which of its events a card showed it. */
  entry?: string;
  through?: string;
  /** plugin/deliver: all that was asked. */
  sent?: OpParams<"plugin/deliver">;
  /** topic/dissolve: whether its sessions close too. */
  close_sessions?: boolean;
  model?: string;
  effort?: string;
  service?: string;
}

/**
 * Layout by window width (tokens breakpoint; modules §1): wide ≥ 1024 the rail, the sidebar and the main
 * area; medium 720–1023 the rail always, the sidebar folded and called over the main area; narrow < 720
 * (only in a browser) one column at touch sizes, the rail folded too behind a button at the top left.
 */
export type Tier = "wide" | "medium" | "narrow";

/**
 * The sidebar beside the rail, folded away (only the rail is left), or (medium tier) called over the main
 * area. Wide starts docked, medium folded (feedback 6).
 */
export type SidebarMode = "docked" | "rail" | "overlay";

/**
 * The window shows one module at a time; the icon rail at the far left switches them (feedback 6):
 * topics, sessions, the inbox, automations, plugins and devices at the top, settings at the bottom. The sidebar's content
 * follows; the inbox, plugins and devices have none (modules §1).
 */
export type Module = "topics" | "sessions" | "inbox" | "tasks" | "plugins" | "devices" | "settings";

/** The inbox, the plugins and the devices take the whole area right of the rail. */
export const hasSidebar = (module: Module): boolean => module === "topics" || module === "sessions" || module === "tasks" || module === "settings";

/** Settings: three groups, all about this app (modules §3). */
export const SETTINGS_GROUPS = ["general", "notifications", "about"] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

/** A card's second layer in the device module's drawer (modules §4): one category of its settings. */
export type DrawerPage = "models" | "backup" | "connection" | "agents";

/**
 * What the device module's drawer shows (modules §4), always in the current domain: one card's settings
 * (its first layer, or one category of them), adding a node, pairing a client, or joining a domain.
 */
export type Drawer = { kind: "card"; role: "hub" | "node" | "client"; id: string; page?: DrawerPage } | { kind: "addNode" } | { kind: "pairClient" } | { kind: "joinDomain" };

/**
 * Dev panel: the sample's connections as they are, one machine offline, one domain's hub out of reach, or
 * that hub out of reach after saying it is restarting (a longer grace, states.md §2).
 */
export type ConnectionScenario = "sample" | "machine" | "hub" | "restart";

/** Dev panel width presets; "auto" fills the window. */
export const WIDTHS = ["auto", 1280, 900, 680, 400] as const;
export type Width = (typeof WIDTHS)[number];

/** What is open beside the conversation of session `id`. */
export const readerOf = (s: Pick<State, "readers">, id: string | undefined): Reader | null => (id !== undefined && s.readers[id]) || null;

/** The panels without session `id`'s. */
export function withoutReader(readers: State["readers"], id: string): State["readers"] {
  if (!(id in readers)) return readers;
  const { [id]: _closed, ...rest } = readers;
  return rest;
}

export function tierOf(width: number): Tier {
  if (width < BREAKPOINT.medium) return "narrow";
  return width < BREAKPOINT.wide ? "medium" : "wide";
}

export interface RemovalFailure {
  code: string;
  sessions?: number;
}

export interface State {
  module: Module;
  /**
   * The domain the window works in (modules §1 “Domains”): the one of the session or new-session page on screen, of the
   * task or device last opened. The new-session page from “New Session” starts in it and a new task goes in it, unless
   * `scope` names one; what the pages list is up to `scope` alone. Null only with no domain at all: the sample starts on its
   * first one, and in the App the hub data sets it as soon as a domain is there (data/screens.ts).
   */
  domain: string | null;
  /** The domain filter's choice (modules §1 “Domain filter”), null for all; `scopeOf` says whether it counts now. */
  scope: string | null;
  /** The one repository the session list is narrowed to, by its group key (components §3); null for all. Not kept over a restart. */
  repo: string | null;
  settingsGroup: SettingsGroup;
  /** The device module's drawer; closed when the window goes over to another domain. */
  drawer: Drawer | null;
  /** The automation whose page is open (modules §2); null: the first one listed. */
  task: string | null;
  /** A new automation is being written instead. */
  newTask: NewTask | null;
  /** Narrow tier, settings: the group list or a group's page. */
  settingsPage: "nav" | "group";
  /** First launch: no domain yet, the window is the pairing page. */
  first: boolean;
  connection: ConnectionScenario;
  /** Which host the dev preview pretends to be (inside Electron the real one always wins). */
  host: "electron" | "browser";
  width: Width;
  frameWidth: number;
  tier: Tier;
  sidebar: SidebarMode;
  /** A docked sidebar that gave way to two sessions side by side (room.ts) is called over the main area. */
  sidebarCalled: boolean;
  /** Narrow tier: the rail is called over the page from the button at the top left. */
  railOpen: boolean;
  /** The sessions sidebar's search field is out (its icon was pressed, or ⌘F). */
  searchOpen: boolean;
  /** Narrow tier: which of the two pages is showing (topics, sessions and automations modules). */
  page: "list" | "detail";
  /** Narrow tier: where the list was scrolled when it gave way to the session page. */
  listOffset: number;
  /** Sidebar width the user dragged to (tokens size.desktop sidebar-min … sidebar-max). */
  sidebarWidth: number;
  theme: Theme;
  lang: Lang;
  marks: MarkStyle;
  /** Popup surface under comparison: solid (default) or frosted glass. */
  popup: "solid" | "blur";
  /** Dev panel: the OS accent to look at the app under; "system" follows the host (modules §3, foundations §Colors). */
  accent: Accent;
  dataset: Dataset;
  snap: Snapshot;
  /** The user's folds of Pinned, domains, devices and repositories (`navRows` keys): a missing key is open. */
  expanded: Record<string, boolean>;
  archiveOpen: boolean;
  query: string;
  /** Keyboard cursor: a row key from `navRows`. */
  cursor: string | null;
  detail: Detail;
  topicPage: TopicPage;
  /** By topic id, and `GRAPH`, `INBOX` and `TASKS`: a page opened again is as it was left. */
  topicViews: Readonly<Record<string, TopicView>>;
  /** The drawer's width the user dragged to; null: half of the room. */
  besideWidth: number | null;
  /** Which of two sessions side by side the keyboard works on. */
  besideFocus: boolean;
  /** The topic renamed in place, by its id. */
  renamingTopic: string | null;
  renaming: string | null;
  removals: Record<string, RemovalFailure | "pending">;
  /** Live sessions whose `session/close` is waiting on the hub or session list to confirm archiving. */
  closing: Record<string, true>;
  /** What is open beside each session's conversation, by its id: it stays with the session, so returning to it shows it again (files §1). */
  readers: Readonly<Record<string, Reader>>;
  /** Receipt lines left under a conversation after its cards were answered (this run only). */
  receipts: Record<string, string[]>;
  /** Sessions opened from a letter or a creation row, the latest last: Back retraces them (flows §10). */
  trail: Jump[];
  /** The jump just popped from the trail, including returns with no scroll anchor. */
  retraced: Jump | null;
  /** Back from one of them: where the conversation of `id` is put once it shows. */
  backTo: { id: string; anchor: Anchor } | null;
  log: ActionRecord[];
}

export interface Actions {
  setHost(host: "electron" | "browser"): void;
  setWidth(width: Width): void;
  measureFrame(frameWidth: number): void;
  setSidebar(mode: SidebarMode): void;
  setSidebarWidth(width: number): void;
  /** ⌘\ or the button by the window controls: wide folds the sidebar away and back; medium calls it over the main area and puts it away; narrow calls the rail. */
  toggleSidebar(): void;
  /** The sidebar comes back (wide: docked; medium: over the main area). */
  expandSidebar(): void;
  setRailOpen(open: boolean): void;
  setSearchOpen(open: boolean): void;
  setModule(module: Module): void;
  openSettings(group?: SettingsGroup): void;
  setSettingsGroup(group: SettingsGroup): void;
  /** The device module, with its drawer showing `drawer` (null: closed); `domain`: the card's, the window then works in it. */
  openDrawer(drawer: Drawer | null, domain?: string): void;
  /** The automations module, with that one's page open (null: the first one listed); the window then works in its domain. */
  openTask(id: string | null, domain?: string): void;
  /** The automations module, with the page a new one is written on. */
  startTask(start: NewTask): void;
  /** The domain the window works in changes (a session, task or device of another domain opened); a device drawer of the one it leaves closes. */
  setDomain(domain: string): void;
  /** The domain filter: the pages list only this domain, or all of them (null). Kept on this computer; every window follows. */
  setScope(scope: string | null): void;
  setRepo(repo: string | null): void;
  setFirst(first: boolean): void;
  setConnection(which: ConnectionScenario): void;
  /**
   * Back: back to the session a letter or a creation row was followed from, to where it was read; else (narrow
   * tier) from the session page back to the list, or from a settings group back to the groups.
   */
  back(): void;
  /** Narrow tier: the list in place of the session page; the session stays open and what Back retraces stays. */
  showList(): void;
  setTheme(theme: Theme): void;
  setLang(lang: Lang): void;
  setMarks(marks: MarkStyle): void;
  setPopup(popup: "solid" | "blur"): void;
  setAccent(accent: Accent): void;
  setDataset(dataset: Dataset): void;
  setQuery(query: string): void;
  setCursor(key: string | null): void;
  setExpanded(key: string, open: boolean): void;
  setArchiveOpen(open: boolean): void;
  openSession(id: string, face?: Face): void;
  /** The topics page on that topic, `beside` in its drawer (its main session: the middle alone), else as it was left. */
  openTopic(id: string, beside?: string, face?: Face): void;
  /** The topics page on the relation graph. */
  openGraph(): void;
  /** Opens a session next to what the page on screen shows (topics, the inbox, automations, plugins). */
  openBeside(id: string, face?: Face): void;
  closeBeside(): void;
  /** Where a notification leads: a topic's session on its topic, any other on the sessions page. */
  openCalled(id: string, face?: Face): void;
  /**
   * Opens a session from the page on screen: one named in a conversation, resumed or forked there. On the topics page it
   * stays there where it can: next to the main session of its own topic, or next to the graph; the inbox, the automations and the plugins page keep every one.
   */
  openFrom(id: string, face?: Face): void;
  /** The page a topic's next main session is started on. */
  replaceMain(id: string): void;
  /** The page a topic is started on. */
  startTopic(): void;
  focusPane(beside: boolean): void;
  setBesideWidth(width: number | null): void;
  renameTopic(id: string | null): void;
  /** Opens the session a letter or a creation row names (flows §10); Back comes back to this one, to `anchor`. */
  jump(to: string, anchor: Anchor | null): void;
  /** The conversation is back where it was read (or that place is no longer there). */
  arrived(): void;
  newSession(from: NewFrom | null): void;
  /** Send on the new-session page: the prompt's first line becomes the title; `fresh`, the worktree made with it. Returns the new id. */
  create(
    target: { machine: string; repo: string; project?: string; branch: string; agent: Agent; fresh?: NewWorktree | undefined },
    prompt: string,
    selection?: { service?: string; model?: string; effort?: string },
  ): string;
  /** “Import Project…” on the new-session page: the folder is appended to the device's projects; returns where it puts the session. */
  importProject(machine: string, path: string, git: boolean): Target;
  /** Send in a session's composer (the prototype only records it). */
  send(id: string): void;
  /** Turns session `id`, on screen, to its conversation or its terminal. */
  setFace(id: string, face: Face): void;
  /** A card answered: leaves a receipt, the session goes back to work (or waits, for a plan sent back). */
  answer(id: string, choice: string, receipt: string, next: Phase, values?: Record<string, unknown>): void;
  openReader(reader: Reader): void;
  /** Closes what is open beside session `id`'s conversation. */
  closeReader(id: string): void;
  queue(id: string): void;
  /** A queued message sent into the running turn (“Steer Now”). */
  steer(id: string): void;
  /** Sends the interrupt (to the hub in the App) and records it; in the sample detail/extras.ts plays what follows. */
  interrupt(id: string): void;
  startRename(id: string): void;
  commitRename(id: string, title: string): void;
  cancelRename(): void;
  close(id: string): void;
  /** Back from the archive; `branch` when its branch is gone and the user picked where it goes. */
  restore(id: string, branch?: string): void;
  copyId(id: string): void;
  /** A rewind or fork confirmed, or an unsent message resent or deleted (states.md §1). */
  history(kind: "rewind" | "fork" | "resend" | "delete_unsent", id: string, turn: number, files?: "restore" | "keep"): void;
  /** Simulated hub event (dev panel and checks). */
  simulate(id: string, phase: Phase): void;
}

/** What a change of sample or of language resets: the snapshot, and everything that points into it. */
export type Fresh = Pick<
  State,
  | "dataset"
  | "lang"
  | "snap"
  | "expanded"
  | "archiveOpen"
  | "query"
  | "cursor"
  | "detail"
  | "topicPage"
  | "topicViews"
  | "page"
  | "listOffset"
  | "renaming"
  | "removals"
  | "closing"
  | "readers"
  | "receipts"
  | "trail"
  | "retraced"
  | "backTo"
  | "connection"
  | "domain"
  | "drawer"
  | "task"
  | "newTask"
>;

export type Store = State & Actions;

/** macOS accent colors the dev panel can try (the app itself follows the OS). */
export const ACCENTS = ["system", "blue", "purple", "orange", "graphite"] as const;
export type Accent = (typeof ACCENTS)[number];
