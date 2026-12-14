import type { SearchAddon } from "@xterm/addon-search";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";

/** The terminal faces on screen, by their outer element, and how each opens its find bar. */
const openers = new WeakMap<Element, () => void>();

/** ⌘F while a terminal face (or its find bar) has the focus finds in that terminal, not in the sidebar (flows “Key handling”). */
export function findInTerminal(): boolean {
  const face = document.activeElement?.closest(".terminal-face");
  const open = face ? openers.get(face) : undefined;
  if (!open) return false;
  open();
  return true;
}

export function registerFind(face: Element, open: () => void): () => void {
  openers.set(face, open);
  return () => openers.delete(face);
}

/**
 * Find in the terminal, at its top right: the words, previous and next, close. Enter finds the next
 * match, ⇧Enter the previous one, Esc closes it and the focus goes back to the terminal. The match
 * is selected (⌘C copies it); no match turns the words red, nothing else is written.
 */
export function TerminalFind({ search, focus, onClose }: { search: SearchAddon; focus: number; onClose: () => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [missing, setMissing] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every ⌘F (a new `focus`) puts the cursor back in the field.
  useEffect(() => input.current?.select(), [focus]);
  const find = (words: string, back: boolean, incremental = false) => {
    if (!words) {
      setMissing(false);
      return;
    }
    setMissing(!(back ? search.findPrevious(words) : search.findNext(words, { incremental })));
  };
  return (
    <div className="absolute top-2 right-3 flex h-row items-center gap-1 rounded-item bg-surface pl-1 text-base text-text shadow-dock">
      <Icon icon={Search} className="text-text2" />
      <input
        ref={input}
        type="text"
        value={query}
        aria-label={t("detail.terminalFind")}
        aria-invalid={missing}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value);
          find(e.target.value, false, true);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            find(query, e.shiftKey);
          }
        }}
        className={`w-24 min-w-0 bg-transparent text-base outline-none ${missing ? "text-err" : "text-text"}`}
      />
      <span className="flex">
        <IconButton small icon={ChevronUp} label={t("detail.findPrevious")} onClick={() => find(query, true)} />
        <IconButton small icon={ChevronDown} label={t("detail.findNext")} onClick={() => find(query, false)} />
        <IconButton small icon={X} label={t("menu.close")} onClick={onClose} />
      </span>
    </div>
  );
}
