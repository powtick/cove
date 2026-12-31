import { type RefObject, useLayoutEffect, useRef } from "react";

type Page = RefObject<HTMLElement | null>;

const idle = () => document.activeElement === null || document.activeElement === document.body;
const focus = (e: Element | null | undefined) => e instanceof HTMLElement && e.focus({ preventScroll: true });
const rowsOf = (page: Page) => [...(page.current?.querySelectorAll<HTMLElement>("[data-entry] > [data-row]") ?? [])];
const usable = (e: Element | null) => (e?.isConnected && !e.matches(":disabled") ? e : null);

/**
 * The keyboard follows a plugin request's drawer (inbox §4). It goes to the start of a card that opens, never to one of
 * its buttons; into the session opened from it, and back to what was pressed for that. Once the drawer is gone it is on
 * the request's row, or on the row that took its place.
 */
export function useDrawerFocus(page: Page, approval: string | undefined, covered: boolean) {
  useOpened(page, approval);
  useCovered(page, approval, covered);
  useHome(page, approval);
}

/** A card that opens takes the focus; one drawn anew only when the old one took it along. */
function useOpened(page: Page, approval: string | undefined) {
  const before = useRef<{ approval: string | undefined; start: Element | null }>({ approval: undefined, start: null });
  useLayoutEffect(() => {
    const start = page.current?.querySelector("[data-card-body]") ?? null;
    if (approval !== before.current.approval || (start !== before.current.start && idle())) focus(start);
    before.current = { approval, start };
  });
}

function useCovered(page: Page, approval: string | undefined, covered: boolean) {
  const pressed = useRef<{ approval: string; by: Element | null } | null>(null);
  useLayoutEffect(() => {
    if (approval === undefined) pressed.current = null;
    else if (covered && !pressed.current) {
      pressed.current = { approval, by: document.activeElement };
      focus(page.current?.querySelector("[data-beside] [data-scroll]"));
    } else if (!covered && pressed.current) {
      if (pressed.current.approval === approval) focus(usable(pressed.current.by) ?? page.current?.querySelector("[data-card-body]"));
      pressed.current = null;
    }
  }, [page, approval, covered]);
}

/** The row a card belongs to, by its place in the list; `back`: it has been given the focus. */
interface Home {
  readonly id: string;
  readonly index: number;
  readonly back: boolean;
}

/** With no card open. The row can go a moment after its card, once the hub has the answer: the next one takes the focus then. */
function goHome(home: Home, rows: readonly HTMLElement[], index: number): Home | null {
  if (home.back && index >= 0 && idle()) return home;
  if (idle()) rows[index >= 0 ? index : Math.min(home.index, rows.length - 1)]?.focus();
  return index >= 0 && rows[index] === document.activeElement ? { ...home, index, back: true } : null;
}

function useHome(page: Page, approval: string | undefined) {
  const home = useRef<Home | null>(null);
  useLayoutEffect(() => {
    const id = approval ?? home.current?.id;
    if (id === undefined) return;
    const rows = rowsOf(page);
    const index = rows.findIndex((row) => row.parentElement?.dataset.entry === id);
    if (approval === undefined) home.current = home.current && goHome(home.current, rows, index);
    else if (index >= 0 || home.current?.id !== id) home.current = { id, index, back: false };
  });
}
