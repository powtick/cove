import { Check, Folder, Search } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { type Snapshot, searchTargets, type Target } from "../shared";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { syncSpinElement } from "../ui/spinSync";

function typing(e: KeyboardEvent, filtering: boolean) {
  if (e.ctrlKey || e.metaKey) return false;
  return e.key.length === 1 || e.key === "Process" || e.key === "Dead" || (filtering && e.key === "Backspace");
}

/** Mounted with the project popup. Its typeahead searches across both menu levels (components §11). */
export function ProjectFilter({ snap, target, onPick, children }: { snap: Snapshot; target: Target; onPick: (next: Target) => void; children: (hover: boolean) => ReactNode }) {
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
  const results = useMemo(() => (query ? searchTargets(snap, target, query) : []), [snap, target, query]);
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
        const row = results[active];
        if (row) onPick(row.target);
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
      <div className={query ? "sticky top-0 z-10 flex h-menu-item items-center gap-1 bg-surface px-1 text-small text-text2" : "sr-only"}>
        <Icon icon={Search} />
        <input
          ref={field}
          type="text"
          tabIndex={-1}
          aria-label={t("sidebar.search")}
          aria-activedescendant={results[active] ? `project-hit-${active}` : undefined}
          className="w-0 min-w-0 flex-1 bg-transparent outline-none"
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
            key={`${item.target.project ?? item.target.repo}/${item.target.branch}`}
            id={`project-hit-${i}`}
            ref={active === i ? selected : null}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={`flex h-menu-item w-full max-w-dialog scroll-mt-menu-item items-center gap-1 rounded-item px-1 text-left outline-none ${active === i ? "bg-sel" : ""}`}
            onPointerMove={() => setActive(i)}
            onClick={() => onPick(item.target)}
          >
            <Icon icon={Folder} className="shrink-0 text-text3" />
            <span className="truncate">{item.label}</span>
            {item.running && <span ref={syncSpinElement} className="dot shrink-0" data-attention="working" role="img" aria-label={t("newSession.running")} />}
            <span className="flex-1" />
            {item.detail && <MiddleText text={item.detail} keep={8} className="max-w-label shrink-0 pl-2 text-text3" />}
            {item.checked && <Icon icon={Check} className="shrink-0 text-text2" />}
          </button>
        ))
      )}
    </>
  );
}
