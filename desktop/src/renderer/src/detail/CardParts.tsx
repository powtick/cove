import { ArrowRight, type LucideIcon, Pencil } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, useEffect, useRef } from "react";
import type { InteractionReply } from "../data/session-actions";
import { useT } from "../i18n";
import { Icon } from "../ui/Icon";

/*
 * The pieces every waiting card is built from (components §8, §9): the shell with its first row, the
 * numbered rows, the row to write your own, and the buttons. The other cards are in
 * AskCards.tsx and FormCard.tsx; Cards.tsx picks the one this session waits on.
 */

/** What answering a card does: the choice's id, what the receipt says, where the session goes, a form's masked values, and the structured ABP reply. */
export type Done = (choice: string, what: string, next?: "running" | "stopped", values?: Record<string, unknown>, reply?: InteractionReply) => void;

/**
 * The shell: a box like the input box (surface, hairline, radius 16), padding 14 / 16 / 10. The
 * first row is the kind; `end` sits at its right. Scrolls when the bottom area reaches its height
 * limit; `fixed`: the card scrolls a part of itself instead (a form's fields, its buttons staying).
 */
export function Shell({
  icon,
  kind,
  end,
  label,
  children,
  onKeyDown,
  fixed = false,
}: {
  icon: LucideIcon;
  kind: string;
  end?: ReactNode;
  label: string;
  children: ReactNode;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  fixed?: boolean;
}) {
  return (
    <section aria-label={label} onKeyDown={onKeyDown} className="ask-card flex min-h-0 flex-col rounded-ask bg-surface pt-card-top pb-card-bottom shadow-dock">
      <div className={`flex min-h-0 flex-col gap-1 px-2 ${fixed ? "overflow-hidden" : "overflow-y-auto"}`}>
        <div className="flex h-act shrink-0 items-center gap-tight text-caption text-text2">
          <Icon icon={icon} className="size-icon" />
          <span className="min-w-0 flex-1 truncate">{kind}</span>
          {end}
        </div>
        {children}
      </div>
    </section>
  );
}

/** Focus goes to the card when it appears, unless the keyboard is busy in the sidebar (↑↓ open sessions there) or with another session beside this one. */
export function useFocusOnAppear<T extends HTMLElement>(key: unknown, inside?: string) {
  const ref = useRef<T>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus when the question or the session changes
  useEffect(() => {
    const at = document.activeElement;
    const pane = at?.closest("[data-pane]");
    const busy = at?.closest("#session-tree, #search-input, [role=menu], [data-bg-pop], [data-agent-panel] textarea") || (pane && !pane.contains(ref.current));
    const target = inside ? ref.current?.querySelector<HTMLElement>(inside) : ref.current;
    if (!busy) target?.focus({ preventScroll: true });
  }, [key]);
  return ref;
}

/** Number keys pick the Nth row, ↑↓ move between the rows; Enter is the focused row's own. Not while typing or with a modifier. */
export function rowKeys(e: KeyboardEvent<HTMLElement>, count: number, pickNth: (k: number) => void) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey || e.altKey) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-choice]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length > 0) {
    e.preventDefault();
    rows[(at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]?.focus();
  } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= count) {
    e.preventDefault();
    pickNth(Number(e.key) - 1);
  }
}

export function Button({
  children,
  onClick,
  primary = false,
  disabled = false,
  ref,
}: {
  children: ReactNode;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement> | undefined;
}) {
  const tone = primary ? "bg-accent text-on-accent hover:opacity-90" : "bg-fill2 text-text hover:bg-sel";
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex h-button shrink-0 items-center rounded-pill px-2 text-small font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-40 ${tone}`}
    >
      {children}
    </button>
  );
}

/** A small icon button on the first row (‹ › ×). */
export function HeadButton({ icon, label, onClick, disabled = false }: { icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-act shrink-0 items-center justify-center rounded-item text-text3 outline-none hover:bg-fill hover:text-text focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <Icon icon={icon} className="size-icon" />
    </button>
  );
}

/**
 * One numbered row: the index in a small square, the label, the agent's note after it on the same
 * line in text3 (cut off; the whole note on hover). Hover or keyboard: a faint fill and → at the end.
 * `checked` (each ticked row of a multiple choice, or the one picked when paging back), like Codex:
 * the fill and → stay and the square turns over (text-colored ground, the number in the page's color).
 */
export function Row({
  n,
  label,
  desc,
  recommended = false,
  role = "button",
  checked = false,
  onClick,
}: {
  n: number;
  label: string;
  desc?: string | undefined;
  recommended?: boolean;
  role?: "button" | "radio" | "checkbox";
  checked?: boolean;
  onClick: () => void;
}) {
  const t = useT();
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or checkbox, or a plain button, chosen at run time.
    <button
      type="button"
      data-choice=""
      role={role === "button" ? undefined : role}
      aria-checked={role === "button" ? undefined : checked}
      title={desc ? `${label} · ${desc}` : undefined}
      onClick={onClick}
      // The pointer takes over from the keyboard inside the list, so only one row is lit.
      onPointerEnter={(e) => e.currentTarget.parentElement?.contains(document.activeElement) && e.currentTarget.focus({ preventScroll: true })}
      data-checked={checked ? "" : undefined}
      className="group/opt -mx-1 flex h-ask-row shrink-0 items-center gap-1 rounded-row px-1 text-left text-small text-text outline-none hover:bg-fill focus-visible:bg-fill data-checked:bg-sel"
    >
      <span className="index-box" data-checked={checked ? "" : undefined} aria-hidden="true">
        {n}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-1">
        <span className="max-w-full shrink-0 truncate">{label}</span>
        {recommended && <span className="shrink-0 rounded-tag bg-accent-fill px-tight text-caption text-text">{t("detail.recommended")}</span>}
        {desc && <span className="min-w-0 truncate text-text3">{desc}</span>}
      </span>
      <Icon icon={ArrowRight} className="invisible text-text3 group-hover/opt:visible group-focus-visible/opt:visible group-data-checked/opt:visible" />
    </button>
  );
}

/** The last row: a pencil and a box to write your own (the card's one placeholder, an owner's exception to H13), then the buttons. */
export function WriteRow({
  value,
  onChange,
  onEnter,
  placeholder,
  label,
  secret = false,
  box = true,
  boxRef,
  children,
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter: () => void;
  placeholder: string | undefined;
  label: string;
  secret?: boolean;
  /** False when the agent takes no written answer: only the buttons, at the end. */
  box?: boolean;
  boxRef?: Ref<HTMLInputElement>;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 pt-tight">
      {!box ? (
        <span className="flex-1" />
      ) : (
        <>
          <Icon icon={Pencil} className="text-text3" />
          <input
            ref={boxRef}
            type={secret ? "password" : "text"}
            autoComplete="off"
            value={value}
            // design-lint: allow H13 (the owner asked for this hint on the cards' write-your-own row)
            placeholder={placeholder}
            aria-label={label}
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter();
            }}
            className={`h-button min-w-0 flex-1 bg-transparent text-small text-text outline-none placeholder:text-text3 ${secret ? "font-mono" : ""}`}
          />
        </>
      )}
      {children}
    </div>
  );
}
