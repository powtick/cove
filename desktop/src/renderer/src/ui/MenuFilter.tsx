import { Search } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "./Icon";

function typing(e: KeyboardEvent, filtering: boolean) {
  if (e.ctrlKey || e.metaKey) return false;
  return e.key.length === 1 || e.key === "Process" || e.key === "Dead" || (filtering && e.key === "Backspace");
}

/** A list whose hits come from elsewhere: what it shows now, whatever is typed. */
export interface Given<T> {
  readonly hits: readonly T[];
  /** Changes when another query's hits took the place of these, not when more of the same follow. */
  readonly turn: number;
  /** Which one the keyboard starts on. */
  readonly start: number;
  /** What was typed last has no answer yet: Return picks nothing. */
  readonly pending: boolean;
  readonly onQuery: (query: string) => void;
}

/**
 * Mounted with a menu's popup: typing finds among its items, in all its levels (components §11 “Searching projects and
 * worktrees”). The field shows once something is typed, or from the start in a long list (`always`). With `given` the
 * hits stand there from the start and the children come after them.
 */
export function MenuFilter<T>({
  find,
  given,
  keyOf,
  row,
  onPick,
  always = false,
  children,
}: {
  find?: (query: string) => readonly T[];
  given?: Given<T>;
  keyOf: (item: T) => string;
  /** What a hit says, from its icon to its end. */
  row: (item: T) => ReactNode;
  onPick: (item: T) => void;
  always?: boolean;
  children: (hover: boolean) => ReactNode;
}) {
  const t = useT();
  // When the two levels come back under a stationary pointer, Esc must still dismiss the menu.
  const [hover, setHover] = useState(true);
  useEffect(() => {
    if (hover) return;
    const moved = () => setHover(true);
    window.addEventListener("pointermove", moved, { once: true });
    return () => window.removeEventListener("pointermove", moved);
  }, [hover]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(given?.start ?? 0);
  const field = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const found = useMemo(() => (query ? (find?.(query) ?? []) : []), [find, query]);
  const results = given?.hits ?? found;
  const { onQuery, turn, start = 0, pending = false } = given ?? {};
  const searches = given !== undefined;
  const listed = searches || query !== "";
  const change = useCallback(
    (value: string) => {
      if (!value) setHover(false);
      setQuery(value);
      if (onQuery) onQuery(value);
      else setActive(0);
    },
    [onQuery],
  );
  const [shown, setShown] = useState(turn);
  if (shown !== turn) {
    setShown(turn);
    setActive(query ? 0 : start);
  }

  // Where typing is what the list is for, the field has the focus from the start.
  useLayoutEffect(() => {
    if (query || searches) field.current?.focus({ preventScroll: true });
    else if (field.current === document.activeElement) field.current?.closest<HTMLElement>('[role="menu"]')?.focus();
  }, [query, searches]);
  // More of the same hits leave the list where it is scrolled.
  const list = given ? turn : results;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows what is highlighted, in a new list too
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active, list]);

  useEffect(() => {
    const select = (key: string) => {
      if (key === "Escape") change("");
      else if (key === "Enter") {
        const hit = results[active];
        if (hit && !pending) onPick(hit);
      } else if (results.length) {
        setActive((active + results.length + (key === "ArrowDown" ? 1 : -1)) % results.length);
      }
    };
    // Capture before the popup's own jump-to-letter handler, including while a submenu has focus.
    const filter = (e: KeyboardEvent) => {
      const input = field.current;
      if (!input || input.closest("[data-ending-style]") || e.isComposing) return;
      if (typing(e, !!query)) {
        e.stopPropagation();
        // Keep browser text editing, dead keys and composition in the real field.
        input.focus({ preventScroll: true });
        return;
      }
      if (!listed || (!query && e.key === "Escape") || !["Escape", "Enter", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      select(e.key);
    };
    window.addEventListener("keydown", filter, true);
    return () => window.removeEventListener("keydown", filter, true);
  }, [active, change, listed, onPick, pending, query, results]);

  return (
    <>
      <div className={query || always ? "sticky top-0 z-10 flex h-menu-item shrink-0 items-center gap-1 bg-surface px-1 text-small text-text2" : "sr-only"}>
        <Icon icon={Search} />
        <input
          ref={field}
          type="text"
          tabIndex={-1}
          aria-label={t("sidebar.search")}
          aria-activedescendant={results[active] ? `menu-hit-${active}` : undefined}
          className="w-0 min-w-0 flex-1 bg-transparent text-text outline-none"
          value={query}
          onChange={(e) => change(e.target.value)}
        />
      </div>
      {!listed ? (
        children(hover)
      ) : !searches && results.length === 0 ? (
        <div role="status" className="flex min-h-menu-item max-w-dialog items-center px-1 wrap-anywhere text-text3">
          {t("sidebar.noResults", { q: query })}
        </div>
      ) : (
        results.map((item, i) => (
          <button
            key={keyOf(item)}
            id={`menu-hit-${i}`}
            ref={active === i ? selected : null}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={`flex h-menu-item w-full max-w-dialog scroll-mt-menu-item items-center gap-1 rounded-item px-1 text-left outline-none ${active === i ? "bg-sel" : ""}`}
            onPointerMove={() => setActive(i)}
            onClick={() => onPick(item)}
          >
            {row(item)}
          </button>
        ))
      )}
      {searches && children(hover)}
    </>
  );
}
