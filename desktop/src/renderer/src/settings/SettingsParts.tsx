import { Check, ChevronDown, Copy, type LucideIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useT } from "../i18n";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { useCopied } from "../ui/useCopied";
import { useSettings } from "./store";

/*
 * Settings-local layout pieces on the desktop type scale (foundations §Type): page title `title` (18/24, 600),
 * rows and values `base` (14/22), group titles `small` 600 and buttons, menus `small` (13/18), tags and
 * times `caption` (12/16), addresses and fingerprints `code` (12/18); neutral focus rings.
 */

type Tone = "secondary" | "ghost";

const TONE: Record<Tone, string> = {
  secondary: "bg-fill2 text-text hover:bg-sel",
  ghost: "text-text2 hover:bg-fill hover:text-text",
};

/** Neutral settings button (13/18, neutral gray focus ring). */
function SettingsButton({ children, tone = "secondary", icon, onClick, label }: { children?: ReactNode; tone?: Tone; icon?: LucideIcon | undefined; onClick: () => void; label?: string | undefined }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`no-drag flex h-button shrink-0 items-center gap-tight rounded-item px-1 text-small whitespace-nowrap outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${TONE[tone]} ${children ? "px-2" : "w-button justify-center"}`}
    >
      {icon && <Icon icon={icon} />}
      {children}
    </button>
  );
}

/** The installed version on the About and pairing screens. */
export function AppVersion() {
  const version = useSettings((s) => s.data.app.version);
  return <span className="font-mono text-code text-text select-text">{version}</span>;
}

/** The page's title at the top of the centered `page` column; never an explanatory subtitle. */
export function SettingsHeader({ title }: { title: string }) {
  return (
    <header className="flex min-h-button items-center">
      <h1 className="m-0 min-w-0 flex-1 truncate text-title text-text">{title}</h1>
    </header>
  );
}

/** Grouped settings card: optional group title (13/18, semibold, text2) above a hairline-divided surface. No footnote. */
export function SettingsSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      {title && (
        <div className="flex min-h-hit items-center px-1">
          <h2 className="m-0 min-w-0 truncate text-small font-semibold text-text2">{title}</h2>
        </div>
      )}
      <div className="flex flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface shadow-raised">{children}</div>
    </section>
  );
}

/** One settings row (14/22 body text). */
export function SettingsRow({ label, children }: { label?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-option items-center gap-2 px-2 py-tight">
      {label !== undefined && <span className="min-w-0 shrink-0 text-base text-text">{label}</span>}
      {children !== undefined && <span className={`flex min-w-0 flex-1 items-center gap-1 text-base ${label === undefined ? "text-left" : "justify-end text-right"}`}>{children}</span>}
    </div>
  );
}

/** Settings value picker: renders the current value in 14/22 body text, opens shared DropMenu in place. */
export function SettingsSelect<T extends string | number>({
  label,
  value,
  options,
  name,
  icon,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly T[];
  name: (v: T) => ReactNode;
  icon?: (v: T) => ReactNode;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  if (disabled) return <span className="text-base text-text2">{name(value)}</span>;
  return (
    <DropMenu
      label={label}
      align="end"
      className="group-value flex h-field max-w-full min-w-0 items-center gap-tight text-base text-text hover:bg-fill"
      trigger={
        <>
          {icon?.(value)}
          <span className="min-w-0 truncate">{name(value)}</span>
          <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
        </>
      }
      menu={options.map((o) => (
        <MenuItem key={String(o)} checked={o === value} icon={icon?.(o)} onClick={() => onChange(o)}>
          {name(o)}
        </MenuItem>
      ))}
    />
  );
}

/** Copy to the clipboard; for a moment a check shows in the button (states.md §8), its words stay the same. */
export function CopyButton({ text, label, tone = "ghost" }: { text: string; label?: string; tone?: "secondary" | "ghost" }) {
  const t = useT();
  const [done, copy] = useCopied("copy_setting");
  return (
    <SettingsButton tone={tone} icon={done ? Check : label ? undefined : Copy} label={label ? undefined : t("settings.copy")} onClick={() => copy(text)}>
      {label}
    </SettingsButton>
  );
}

/** A name shown as its value; clicking it edits in place. */
export function NameButton({ text, disabled = false, onClick }: { text: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="group-value flex h-field max-w-full min-w-0 items-center text-base text-text outline-none enabled:hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring disabled:text-text3"
    >
      <MiddleText text={text} />
    </button>
  );
}

/** Renaming in place: Enter or leaving saves, Esc puts the old name back. `title`: the name is a page's title (the device drawer's). */
export function RenameField({
  initial,
  onDone,
  onCancel,
  label,
  title = false,
  problem,
}: {
  initial: string;
  onDone: (v: string) => void;
  onCancel: () => void;
  label: string;
  title?: boolean;
  /** What is wrong with a new name, under the field as it is typed; such a name is not saved. */
  problem?: ((v: string) => string | null) | undefined;
}) {
  const [value, setValue] = useState(initial);
  const [cancelled, setCancelled] = useState(false);
  const wrong = value.trim() === initial ? null : (problem?.(value) ?? null);
  const error = useId();
  const field = (
    <input
      value={value}
      aria-label={label}
      spellCheck={false}
      // biome-ignore lint/a11y/noAutofocus: renaming starts typing at once
      autoFocus
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (!wrong) onDone(value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          setCancelled(true);
          onCancel();
        }
      }}
      onBlur={() => {
        if (!cancelled && !wrong) onDone(value);
      }}
      aria-invalid={wrong !== null || undefined}
      aria-describedby={wrong ? error : undefined}
      className={`h-field w-full min-w-0 rounded-item bg-fill px-1 text-text outline-none focus:inset-ring focus:inset-ring-ring ${title ? "text-title" : "max-w-list text-base"}`}
    />
  );
  if (!problem) return field;
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-tight">
      {field}
      {wrong && (
        <span id={error} role="alert" data-form-error="" className="px-1 text-caption text-err">
          {wrong}
        </span>
      )}
    </span>
  );
}
