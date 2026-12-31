import { create } from "zustand";
import { unscoped } from "../data/view";
import { openDecision } from "../inbox/store";
import { besideOf } from "../panes";
import type { Module } from "../state";
import { useStore } from "../store";
import type { Destination } from "./destinations";

/** An event's card in the drawer of a page. */
export interface Source {
  readonly domain: string;
  readonly plugin: string;
  readonly id: string;
  readonly title: string;
  readonly icon?: string | undefined;
  readonly name?: string | undefined;
  /** What waits in the inbox with it. */
  readonly entry?: string | undefined;
  /** The row it was opened from: the keyboard goes back there. */
  readonly row?: string | undefined;
  /** It was opened from the session in the drawer and lies over that one. */
  readonly above?: boolean;
}

/** What was written on an event's card, where it goes, and where sending it stands. */
export interface EventDraft {
  readonly text: string;
  /** Picked here; without it, where the card says. */
  readonly to?: Destination;
  readonly busy: boolean;
  readonly error?: unknown;
  /** What was sent last and under which id: the same sent again keeps it, so the hub hands the events over once. */
  readonly last?: { readonly what: string; readonly request: string } | undefined;
  /** The session they went to from here. */
  readonly sent?: string;
}

interface EventPanelState {
  /** The card open on each page. */
  readonly open: Readonly<Partial<Record<Module, Source>>>;
  readonly drafts: Readonly<Record<string, EventDraft>>;
}

export const useEventPanel = create<EventPanelState>()(() => ({ open: {}, drafts: {} }));

/** Events that wait together share their card and what is written on it. */
export const keyOf = ({ domain, plugin, id, entry }: Source): string => [domain, plugin, entry === undefined ? id : (unscoped(entry)?.id ?? entry)].join("/");

const put = (module: Module, source: Source | undefined) => useEventPanel.setState((s) => ({ open: { ...s.open, [module]: source } }));

/** Opens an event's card from a row of the page on screen. */
export function showEvent(source: Source): void {
  const { module, closeBeside } = useStore.getState();
  openDecision(undefined);
  closeBeside();
  put(module, source);
}

/** Opens the card of an event a session was given: over that session in the drawer, or back to the card it lies on. */
export function showGivenEvent(source: Source): void {
  const s = useStore.getState();
  const under = useEventPanel.getState().open[s.module];
  const above = besideOf(s) !== undefined;
  if (above && under && !under.above && under.plugin === source.plugin && under.id === source.id) s.closeBeside();
  else put(s.module, { ...source, above });
}

/** Closes the card on the page on screen. What was written stays, unless it was sent. */
export function dismissEvent(): void {
  const { module } = useStore.getState();
  const { open, drafts } = useEventPanel.getState();
  const source = open[module];
  if (!source) return;
  const key = keyOf(source);
  const { [key]: draft, ...others } = drafts;
  useEventPanel.setState({ open: { ...open, [module]: undefined }, drafts: draft?.sent === undefined ? drafts : others });
}

/** Back, where an event's card is what lies on top. */
export function leaveEvent(): boolean {
  const s = useStore.getState();
  const source = useEventPanel.getState().open[s.module];
  if (!source || (besideOf(s) && !source.above)) return false;
  dismissEvent();
  return true;
}

const EMPTY: EventDraft = { text: "", busy: false };

export const useEventDraft = (key: string): EventDraft => useEventPanel((s) => s.drafts[key]) ?? EMPTY;

export function updateEvent(key: string, patch: Partial<EventDraft>): void {
  useEventPanel.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...EMPTY, ...s.drafts[key], ...patch } } }));
}

/** The events are with `session`: said on their card for as long as it is open. */
export function giveEvent(key: string, session: string, left: Pick<EventDraft, "text">): void {
  const { open, drafts } = useEventPanel.getState();
  if (Object.values(open).some((source) => source && keyOf(source) === key)) return updateEvent(key, { ...left, busy: false, error: undefined, last: undefined, sent: session });
  const { [key]: _, ...others } = drafts;
  useEventPanel.setState({ drafts: others });
}
