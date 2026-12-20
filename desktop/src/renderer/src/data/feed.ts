// The session on screen, over its domain's ABP link (api.md §3.1; ABP spec/protocol/sync.md): subscribed while
// it is open, the snapshot kept up to date event by event by the link's engine. The engine never subscribes
// again by itself: told to (`resync`) or on a new link, this does, with the same options. When the link goes
// the last snapshot stays on screen; the domain is then unreachable and the page says so.

import type { ClientOutput } from "@agent-bridge/client";
import { type Cursor, type SessionSnapshot, type SessionStatus, type TerminalInfo, TerminalInfoSchema, type TerminalState } from "@agent-bridge/protocol";
import { SESSION_TAIL_MAX, SESSION_TAIL_TURNS, type ServiceSwitchReceipt, type TerminalDisplay } from "@cove/backend/ops";
import { retainMissing } from "@design/fixtures/background.js";
import { createStore, type StoreApi } from "zustand/vanilla";
import { runDetached } from "../../../shared/detached";
import { handleClosedAsyncInput, reconcileAsyncSnapshot, useAsyncState } from "./async-replies";
import type { HubData } from "./hub";
import type { CoveError, DomainLink } from "./link";
import { readSwitches } from "./switches";
import { scoped } from "./view";

/** How many turns a subscription starts with; older ones come a page at a time. */
export const TAIL_TURNS = SESSION_TAIL_TURNS;
const RECENT_SESSIONS = 8;

/**
 * What came on the terminal's channel since its last picture is kept, so a screen that comes up later (the
 * terminal face mounting, a font loading first) draws at once, without asking for a new picture. Past
 * these bounds it is dropped until the next picture; a screen that comes up then asks for one.
 */
const EARLY_MAX = 4096;
const EARLY_MAX_BYTES = 8 << 20;

/** A picture starts with a full reset (ESC c, ABP terminal.md). */
const isPicture = (bytes: Uint8Array) => bytes[0] === 0x1b && bytes[1] === 0x63;

export interface FeedState {
  /** The session (hub id and the hub's own id) the page shows; null when none. */
  readonly open: { readonly hubId: string; readonly id: string } | null;
  readonly switches: readonly ServiceSwitchReceipt[];
  readonly snapshot: SessionSnapshot | undefined;
  readonly status: SessionStatus | undefined;
  /** Text still arriving, by item. */
  readonly streams: Readonly<Record<string, string>>;
  /** `loading` until the first snapshot; `live` while subscribed; `away` when the link went; `failed` when the hub said no. */
  readonly phase: "idle" | "loading" | "live" | "away" | "failed";
  readonly error: string | undefined;
  /** A page of older turns is being read. */
  readonly older: boolean | "failed";
  /** The terminal channel, when the page asked for it. */
  readonly terminal: TerminalInfo | undefined;
}

export const EMPTY_FEED: FeedState = { open: null, switches: [], snapshot: undefined, status: undefined, streams: {}, phase: "idle", error: undefined, older: false, terminal: undefined };

export interface FeedHost {
  readonly store: StoreApi<HubData>;
  /** A domain's link, ready or not. */
  link(hubId: string): DomainLink | undefined;
  onDropped(listener: (hubId: string) => void): () => void;
}

interface Rewind {
  readonly epoch: number;
  readonly loaded: number;
  readonly removed: ReadonlySet<string>;
}

interface SavedSession {
  readonly snapshot: SessionSnapshot;
  readonly rewind?: Rewind;
}

/** Leave the engine's replay base intact while the hub prepares the new epoch. */
export function afterRewind(snapshot: SessionSnapshot, removed: ReadonlySet<string>): SessionSnapshot {
  return {
    ...snapshot,
    turns: snapshot.turns.filter((turn) => !removed.has(turn.id)),
    items: snapshot.items.filter((item) => !removed.has(item.turn)),
    interactions: snapshot.interactions.filter((interaction) => !removed.has(interaction.turn)),
    ...(snapshot.folds ? { folds: snapshot.folds.filter((fold) => !removed.has(fold.turn)) } : {}),
  };
}

export class SessionFeed {
  readonly store: StoreApi<FeedState> = createStore<FeedState>()(() => EMPTY_FEED);
  readonly #host: FeedHost;
  /** Only closed pages. The cursor always travels with its snapshot and all browsed turns. */
  readonly #recent = new Map<string, Map<string, SavedSession>>();
  #rewind: Rewind | undefined;
  #fork: { hubId: string; id: string; turns: number } | undefined;
  /** Whether the page wants the terminal too. */
  #terminal = false;
  /** Bumped on every subscribe and close: answers to an older one are dropped. */
  #generation = 0;
  #history = 0;
  readonly #screens = new Set<(bytes: Uint8Array) => void>();
  /** The bytes on the terminal's channel since its last picture (`complete` false once they did not fit). */
  #log: { channel: number | undefined; frames: Uint8Array[]; bytes: number; complete: boolean } = { channel: undefined, frames: [], bytes: 0, complete: false };
  /** The size the terminal face wants; asked for once the terminal is there, and again only when it changes. */
  #want: { cols: number; rows: number; display: TerminalDisplay } | undefined;
  /** The size last asked for on this attachment, and whether that request is still out. */
  #asked: string | undefined;
  #sizing: object | undefined;

  constructor(host: FeedHost) {
    this.#host = host;
    host.onDropped((hubId) => {
      this.#recent.delete(hubId);
      if (this.#fork?.hubId === hubId) this.#fork = undefined;
      useAsyncState.getState().clearDomain(hubId);
      if (this.store.getState().open?.hubId === hubId) this.#close(false);
    });
    host.store.subscribe((hub, previous) => {
      const open = this.store.getState().open;
      const now = open ? hub.domains[open.hubId]?.ready === true : false;
      if (now === (open ? previous.domains[open.hubId]?.ready === true : false)) {
        if (open && now && previous.domains[open.hubId]?.data.sessions[open.id]?.pending_switch && !hub.domains[open.hubId]?.data.sessions[open.id]?.pending_switch) this.#switchHistory();
        return;
      }
      if (!open) return;
      if (now) this.#resume();
      else {
        this.#generation++;
        this.#forgetTerminal();
        this.#set({ phase: "away", status: undefined, streams: {}, terminal: undefined });
      }
    });
  }

  /**
   * Shows a session: subscribes to it (and its terminal, when asked), letting go of the one before. The
   * terminal of the session on screen is attached on its own when the page turns to it, without reading
   * the conversation again, and stays attached until the session is closed: turning back to the
   * conversation and to the terminal again draws from what kept coming.
   */
  open(hubId: string, id: string, terminal = false): void {
    const was = this.store.getState().open;
    if (was?.hubId === hubId && was.id === id) {
      if (!terminal && this.#want) {
        // A hidden face stays attached but must not compete for the grid on reconnect.
        this.#want = undefined;
        this.#asked = undefined;
      }
      if (terminal && !this.#terminal) {
        this.#terminal = true;
        this.#attach();
      }
      return;
    }
    this.close();
    this.#terminal = terminal;
    const recent = this.#recent.get(hubId);
    const saved = recent?.get(id);
    this.#rewind = saved?.rewind;
    const snapshot = saved?.snapshot;
    recent?.delete(id);
    this.store.setState({ ...EMPTY_FEED, open: { hubId, id }, snapshot, phase: this.#ready(hubId) ? "loading" : "away" });
    this.#resume();
  }

  #resume(): void {
    const { open, snapshot } = this.store.getState();
    if (open && snapshot) this.#ready(open.hubId)?.engine?.restoreSession(snapshot);
    this.#subscribe(snapshot?.cursor);
  }

  /** The list row may arrive after the fork reply. Only the child takes this initial window. */
  expectFork(hubId: string, id: string, turns: number): void {
    this.#fork = { hubId, id, turns };
  }

  /** A late confirmation belongs to the original page and epoch, even if another chat is open now. */
  confirmedRewind(hubId: string, id: string, epoch: number, turns: readonly string[]): void {
    const state = this.store.getState();
    const active = state.open?.hubId === hubId && state.open.id === id;
    const recent = this.#recent.get(hubId);
    const snapshot = active ? state.snapshot : recent?.get(id)?.snapshot;
    if (!snapshot || epoch !== snapshot.cursor.epoch) return;
    const rewind = { epoch, loaded: snapshot.turns.length, removed: new Set(turns) };
    const visible = afterRewind(snapshot, rewind.removed);
    if (active) {
      this.#rewind = rewind;
      this.#set({ snapshot: visible });
    } else recent?.set(id, { snapshot: visible, rewind });
  }

  /** Re-subscribes for a fresh snapshot. */
  resubscribe(): void {
    if (this.store.getState().open) this.#subscribe(undefined);
  }

  /** The page closed: unsubscribe. */
  close(): void {
    this.#close(true);
  }

  #close(remember: boolean): void {
    const { open, snapshot } = this.store.getState();
    if (remember && open && snapshot) {
      const recent = this.#recent.get(open.hubId) ?? new Map<string, SavedSession>();
      recent.set(open.id, { snapshot, ...(this.#rewind && { rewind: this.#rewind }) });
      const oldest = recent.keys().next().value;
      if (recent.size > RECENT_SESSIONS && oldest !== undefined) recent.delete(oldest);
      this.#recent.set(open.hubId, recent);
    }
    this.#rewind = undefined;
    this.#generation += 1;
    this.#forgetTerminal();
    this.#want = undefined;
    this.#history++;
    this.store.setState(EMPTY_FEED);
    if (!open) return;
    const link = this.#ready(open.hubId);
    if (link)
      runDetached(
        "feed.unsubscribe",
        link.command({ method: "session/unsubscribe", params: { session: open.id } }).catch(() => undefined),
      );
  }

  /** Reads the page of turns before the oldest shown. */
  async older(): Promise<void> {
    const { open, snapshot, older, phase } = this.store.getState();
    if (!open || phase !== "live" || !snapshot?.has_more_before || !snapshot.before || older === true) return;
    const link = this.#ready(open.hubId);
    if (!link) return;
    const generation = this.#generation;
    this.#set({ older: true });
    try {
      await link.command({ method: "session/history", params: { session: open.id, before: snapshot.before, epoch: snapshot.cursor.epoch, turns: TAIL_TURNS } });
      if (generation === this.#generation) {
        this.#read();
        this.#set({ older: false });
      }
    } catch {
      if (generation === this.#generation) this.#set({ older: "failed" });
    }
  }

  /** An output of a domain's engine. */
  onEngine(hubId: string, output: ClientOutput): void {
    const open = this.store.getState().open;
    if (!open || open.hubId !== hubId) return;
    switch (output.type) {
      case "input_closed":
        if (output.session === open.id) handleClosedAsyncInput(scoped(hubId, output.session), output.input);
        return;
      case "session_changed":
      case "synced":
      case "status":
      case "stream":
        if (output.session === open.id) this.#read();
        return;
      case "resync":
        if (output.session === open.id) this.#subscribe(output.after, output.reason === "rewound");
        return;
      case "terminal":
        return this.#screen(output.channel, output.bytes);
      case "terminal_state":
        return this.#terminalState(output.state);
      default:
        return;
    }
  }

  /**
   * The terminal's screen, byte for byte. An attach starts with a whole picture (ESC c first). A screen
   * that comes up later gets what came since the last picture at once; when that was too much to keep,
   * a new picture is asked for.
   */
  onScreen(screen: (bytes: Uint8Array) => void): () => void {
    this.#screens.add(screen);
    const log = this.#log;
    if (log.complete) for (const bytes of log.frames) screen(bytes);
    else if (this.store.getState().terminal) runDetached("terminal.redraw", this.redraw());
    return () => this.#screens.delete(screen);
  }

  /** Asks for the whole picture again, on a new channel. */
  async redraw(): Promise<void> {
    const { open, terminal } = this.store.getState();
    const link = open ? this.#ready(open.hubId) : undefined;
    if (!open || !terminal || !link) return;
    const generation = this.#generation;
    const info = TerminalInfoSchema.safeParse(await link.command({ method: "terminal/attach", params: { session: open.id } }).catch(() => undefined));
    if (generation === this.#generation && info.success) this.#setTerminal(info.data);
  }

  /** Keystrokes for the open session's terminal, on the channel the link has for it now. */
  type(bytes: Uint8Array): void {
    const { open, terminal } = this.store.getState();
    if (!open || !terminal?.writable) return;
    const link = this.#ready(open.hubId);
    const channel = link?.engine?.terminalChannel(open.id);
    if (link && channel !== undefined) link.terminalInput(channel, bytes);
  }

  /** The face reports its measured grid even if only the palette or the physical pixel size changed. */
  resize(cols: number, rows: number, display: TerminalDisplay): void {
    if (cols <= 0 || rows <= 0) return;
    this.#want = { cols, rows, display };
    this.#applySize();
  }

  #applySize(): void {
    const { open, terminal } = this.store.getState();
    const want = this.#want;
    const link = open ? this.#ready(open.hubId) : undefined;
    if (!open || !want || !terminal?.writable || !link || this.#sizing) return;
    const key = JSON.stringify(want);
    if (key === this.#asked) return;
    // Take control once per visible attachment. A theme change must never steal it back from another viewer.
    const take = this.#asked === undefined;
    if (!take && (terminal.controller.kind !== "client" || terminal.controller.conn !== link.engine?.initialized?.connection.id)) return;
    this.#asked = key;
    const sizing = {};
    this.#sizing = sizing;
    const params = { session: open.id, ...want };
    const request = take ? link.command({ method: "terminal/take_control", params }) : link.command({ method: "terminal/resize", params });
    const done = (info?: TerminalInfo) => {
      if (this.#sizing !== sizing) return;
      this.#sizing = undefined;
      if (info) this.#set({ terminal: info });
      // A resize returns {}. Size and controller changes arrive separately in terminal/state.
      // Do not retry a refused or lost request. Coalesce changes while it was out.
      this.#applySize();
    };
    request.then(
      (result) => done(take ? TerminalInfoSchema.safeParse(result).data : undefined),
      () => done(),
    );
  }

  /** Attaches the open session's terminal by itself (the subscription stays as it is). */
  #attach(): void {
    const open = this.store.getState().open;
    const link = open ? this.#ready(open.hubId) : undefined;
    // Without a link the terminal comes with the next subscription (`#terminal` is set).
    if (!open || !link) return;
    const generation = this.#generation;
    link.command({ method: "terminal/attach", params: { session: open.id } }).then(
      (result) => {
        const info = TerminalInfoSchema.safeParse(result);
        if (generation === this.#generation && info.success) this.#setTerminal(info.data);
      },
      // A session without a terminal answers `no_terminal`: the face says the terminal is unavailable.
      () => undefined,
    );
  }

  #ready(hubId: string): DomainLink | undefined {
    const link = this.#host.link(hubId);
    return link?.ready ? link : undefined;
  }

  #set(patch: Partial<FeedState>): void {
    this.store.setState(patch);
  }

  #switchHistory() {
    const { open } = this.store.getState();
    const link = open && this.#ready(open.hubId);
    if (!link || !open) return;
    const request = ++this.#history;
    const current = () => request === this.#history && link === this.#ready(open.hubId);
    runDetached(
      "feed.switch_history",
      readSwitches(link, open.id, current).then((switches) => {
        if (switches && current()) this.#set({ switches });
      }),
    );
  }

  /** Subscribes to the open session: from `after` when the engine still has it, else for a new snapshot. */
  #subscribe(after: Cursor | undefined, rewound = false): void {
    const { open, snapshot, phase } = this.store.getState();
    const link = open ? this.#ready(open.hubId) : undefined;
    if (!open || !link) return;
    this.#switchHistory();
    const generation = ++this.#generation;
    // A resume can also cross a rewind that happened while the client was away.
    const kept = this.#fork?.hubId === open.hubId && this.#fork.id === open.id ? this.#fork.turns : 0;
    const tail = Math.min(SESSION_TAIL_MAX, Math.max(TAIL_TURNS, kept, this.#rewind?.loaded ?? 0, snapshot?.turns.length ?? 0));
    const params = { session: open.id, tail_turns: tail, ...(after ? { after } : {}), ...(this.#terminal ? { terminal: true } : {}) };
    this.#set({ older: false, phase: rewound && snapshot ? phase : "loading" });
    link.command({ method: "session/subscribe", params }).then(
      (result) => {
        if (generation !== this.#generation) return;
        const terminal = TerminalInfoSchema.safeParse(typeof result === "object" && result !== null && !Array.isArray(result) ? result.terminal : undefined);
        this.#read();
        if (terminal.success) this.#setTerminal(terminal.data);
      },
      (error: CoveError) => {
        if (generation !== this.#generation) return;
        // A link that went is handled when it comes back; anything else the hub said is shown.
        if (error.name !== "connection_lost" && error.name !== "not_connected") this.#set({ phase: "failed", error: error.name });
      },
    );
  }

  /**
   * A terminal frame. It is ours when it is on the channel the link's engine has for the open session:
   * the engine learns a new channel from the answer before the frames behind it, which can come in the
   * same read, before the answer's promise settles here.
   */
  #screen(channel: number, bytes: Uint8Array): void {
    const open = this.store.getState().open;
    const engine = open && this.#terminal ? this.#host.link(open.hubId)?.engine : undefined;
    if (!open || engine?.terminalChannel(open.id) !== channel) return;
    this.#remember(channel, bytes);
    for (const screen of this.#screens) screen(bytes);
  }

  #remember(channel: number, bytes: Uint8Array): void {
    let log = this.#log;
    if (isPicture(bytes)) log = this.#log = { channel, frames: [], bytes: 0, complete: true };
    else if (log.channel !== channel) log = this.#log = { channel, frames: [], bytes: 0, complete: false };
    if (!log.complete) return;
    if (log.frames.length >= EARLY_MAX || log.bytes + bytes.length > EARLY_MAX_BYTES) {
      this.#log = { channel, frames: [], bytes: 0, complete: false };
      return;
    }
    log.frames.push(bytes);
    log.bytes += bytes.length;
  }

  #forgetTerminal(): void {
    this.#log = { channel: undefined, frames: [], bytes: 0, complete: false };
    this.#asked = undefined;
    this.#sizing = undefined;
  }

  /** What the bridge says about the terminal; a new channel (a new attach) is asked for the wanted size again. */
  #setTerminal(info: TerminalInfo): void {
    const was = this.store.getState().terminal;
    if (was?.channel !== info.channel) {
      this.#asked = undefined;
      this.#sizing = undefined;
    }
    this.#set({ terminal: info });
    this.#applySize();
  }

  #terminalState(state: TerminalState): void {
    const terminal = this.store.getState().terminal;
    if (!terminal || state.channel !== terminal.channel) return;
    this.#set({ terminal: { ...terminal, cols: state.cols, rows: state.rows, controller: state.controller } });
    this.#applySize();
  }

  /** The engine's current view of the open session. */
  #read(): void {
    const open = this.store.getState().open;
    if (!open) return;
    const link = this.#host.link(open.hubId);
    const engine = link?.engine;
    // A replay response precedes the missed events. Publish them together at session/synced.
    if (!link || !engine?.isSessionSynced(open.id)) return;
    const raw = engine.session(open.id);
    if (!raw) return;
    if (this.#fork?.hubId === open.hubId && this.#fork.id === open.id) this.#fork = undefined;
    if (this.#rewind?.epoch !== raw.cursor.epoch) this.#rewind = undefined;
    const snapshot = this.#rewind ? afterRewind(raw, this.#rewind.removed) : raw;
    const streams: Record<string, string> = {};
    for (const item of snapshot.items) {
      const text = engine.streamText(open.id, item.id)?.text;
      if (text) streams[item.id] = text;
    }
    const status = engine.status(open.id);
    link.launches.observed(snapshot.session, status, this.store.getState().status);
    const prior = this.store.getState().snapshot;
    const state = prior?.cursor.epoch === snapshot.cursor.epoch ? retainMissing(snapshot.session.state, prior.session.state.background) : snapshot.session.state;
    const visible = state === snapshot.session.state ? snapshot : { ...snapshot, session: { ...snapshot.session, state } };
    reconcileAsyncSnapshot(scoped(open.hubId, open.id), visible);
    this.#set({ snapshot: visible, status, streams, phase: "live", error: undefined });
  }
}
