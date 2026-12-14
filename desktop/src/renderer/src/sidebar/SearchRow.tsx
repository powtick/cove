import { Search, X } from "lucide-react";
import { useT } from "../i18n";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { TREE_ID } from "./SessionTree";

export const SEARCH_ID = "search-input";

/**
 * The search field the sidebar's search icon (or the shortcut) opens under the top row, with a fill
 * behind it (feedback 6). Esc clears, a second Esc closes it and goes to the list (so do ↓ and Enter,
 * which keep it open); leaving it empty closes it.
 */
export function SearchRow() {
  const t = useT();
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  const setSearchOpen = useStore((s) => s.setSearchOpen);
  const toList = () => document.getElementById(TREE_ID)?.focus();
  return (
    <label className="mx-1 flex h-row items-center gap-1 rounded-row bg-fill px-1 text-base text-text">
      <Icon icon={Search} className="text-text2" />
      <span className="relative flex min-w-0 flex-1 items-center">
        <input
          id={SEARCH_ID}
          type="text"
          value={query}
          aria-label={t("sidebar.search")}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onBlur={() => {
            if (!useStore.getState().query) setSearchOpen(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              if (query) setQuery("");
              else toList();
            } else if (e.key === "ArrowDown" || e.key === "Enter") {
              e.preventDefault();
              toList();
            }
          }}
          className="w-full min-w-0 bg-transparent text-base text-text outline-none"
        />
      </span>
      {query && (
        <button
          type="button"
          aria-label={t("sidebar.clearSearch")}
          onClick={() => {
            setQuery("");
            document.getElementById(SEARCH_ID)?.focus();
          }}
          className="flex shrink-0 text-text3 outline-none hover:text-text"
        >
          <Icon icon={X} />
        </button>
      )}
    </label>
  );
}
