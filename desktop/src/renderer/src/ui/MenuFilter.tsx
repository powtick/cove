import { Search } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "./Icon";

function typing(e: KeyboardEvent, filtering: boolean) {
  if (e.ctrlKey || e.metaKey) return false;
  return e.key.length === 1 || e.key === "Process" || e.key === "Dead" || (filtering && e.key === "Backspace");
}

/**
 * Mounted with a menu's popup: typing finds among its items, in all its levels (components §11 “Searching projects and
 * worktrees”). The field shows once something is typed, or from the start in a long list (`always`).
 */
export function MenuFilter<T>({
  find,
  keyOf,
  row,
  onPick,
  always = false,
  children,
}: {
  find: (query: string) => readonly T[];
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
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const results = useMemo(() => (query ? find(query) : []), [find, query]);
  const change = useCallback((value: string) => {
    if (!value) setHover(false);
    setQuery(value);
    setActive(0);
  }, []);

  useLayoutEffect(() => {
    if (query) {
      field.current?.focus({ preventScroll: true });
      if (results[active]) selected.current?.scrollIntoView({ block: "nearest" });
    } else if (field.current === document.activeElement) {
      field.current?.closest<HTMLElement>('[role="menu"]')?.focus();
    }
  }, [query, active, results]);

  useEffect(() => {
    const select = (key: string) => {
      if (key === "Escape") change("");
      else if (key === "Enter") {
        const hit = results[active];
        if (hit) onPick(hit);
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
      if (!query || !["Escape", "Enter", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      select(e.key);
    };
    window.addEventListener("keydown", filter, true);
    return () => window.removeEventListener("keydown", filter, true);
  }, [active, change, onPick, query, results]);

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
      {!query ? (
        children(hover)
      ) : results.length === 0 ? (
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
    </>
  );
}
