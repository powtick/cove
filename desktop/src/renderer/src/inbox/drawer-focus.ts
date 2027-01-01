import { type RefObject, useLayoutEffect, useRef } from "react";

type Page = RefObject<HTMLElement | null>;

export interface OpenCard {
  /** The card in the drawer. */
  readonly card: string | undefined;
  /** The row it was opened from; without one it goes back to what was pressed. */
  readonly row: string | undefined;
  /** The session opened from it lies over it, and is there. */
  readonly covered: boolean;
  readonly found: boolean;
}

const idle = () => document.activeElement === null || document.activeElement === document.body;
const focus = (e: Element | null | undefined) => {
  if (!(e instanceof HTMLElement)) return false;
  e.focus({ preventScroll: true });
  return true;
};
const rowsOf = (page: Page) => [...(page.current?.querySelectorAll<HTMLElement>("[data-entry] > [data-row]") ?? [])];
const usable = (e: Element | null) => (e?.isConnected && !e.matches(":disabled") ? e : null);
const start = (page: Page) => page.current?.querySelector("[data-card-body]");

/**
 * The keyboard follows a plugin card's drawer (inbox §4). It goes to the start of a card that opens, never to one of
 * its buttons; into the session opened from it, and back to what was pressed for that. Once the drawer is gone it is on
 * the card's row, or on the row that took its place.
 */
export function useDrawerFocus(page: Page, open: OpenCard) {
  // Before the card takes it: what was pressed for it has the focus still.
  useHome(page, open);
  useOpened(page, open.card);
  useCovered(page, open);
}

/** A card that opens takes the focus; one drawn anew only when the old one took it along. */
function useOpened(page: Page, card: string | undefined) {
  const before = useRef<{ card: string | undefined; at: Element | null | undefined }>({ card: undefined, at: null });
  useLayoutEffect(() => {
    const at = start(page);
    if (card !== undefined && (card !== before.current.card || (at !== before.current.at && idle()))) focus(at);
    before.current = { card, at };
  });
}

/** From a box it goes on to the session's own: what was sent is answered there. */
function into(page: Page, by: Element | null) {
  const session = page.current?.querySelector("[data-beside]");
  return (by?.matches("textarea") && session?.querySelector("textarea:not(:disabled)")) || session?.querySelector("[data-scroll]");
}

function useCovered(page: Page, { card, covered, found }: OpenCard) {
  const pressed = useRef<{ card: string; by: Element | null; in: boolean } | null>(null);
  useLayoutEffect(() => {
    if (card === undefined) pressed.current = null;
    else if (covered) {
      pressed.current ??= { card, by: document.activeElement, in: false };
      if (found && !pressed.current.in) pressed.current.in = focus(into(page, pressed.current.by));
    } else if (pressed.current) {
      if (pressed.current.card === card) focus(usable(pressed.current.by) ?? start(page));
      pressed.current = null;
    }
  }, [page, card, covered, found]);
}

/** The row a card belongs to, by its place in the list, or what was pressed for it; `back`: it has been given the focus. */
interface Home {
  readonly card: string;
  readonly row: string | undefined;
  readonly index: number;
  readonly by: Element | null;
  readonly back: boolean;
}

/** With no card open. The row can go a moment after its card, once the hub has the answer: the next one takes the focus then. */
function goHome(home: Home, rows: readonly HTMLElement[], index: number): Home | null {
  if (home.row === undefined) {
    if (idle()) focus(usable(home.by));
    return null;
  }
  if (home.back && index >= 0 && idle()) return home;
  if (idle()) rows[index >= 0 ? index : Math.min(home.index, rows.length - 1)]?.focus();
  return index >= 0 && rows[index] === document.activeElement ? { ...home, index, back: true } : null;
}

function useHome(page: Page, { card, row }: OpenCard) {
  const home = useRef<Home | null>(null);
  useLayoutEffect(() => {
    const known = home.current;
    const id = card === undefined ? known?.row : row;
    const rows = rowsOf(page);
    const index = id === undefined ? -1 : rows.findIndex((one) => one.parentElement?.dataset.entry === id);
    if (card === undefined) home.current = known && goHome(known, rows, index);
    else if (index >= 0 || known?.card !== card) home.current = { card, row, index, by: known?.card === card ? known.by : document.activeElement, back: false };
  });
}
