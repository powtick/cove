import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { type MouseEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, useEffect, useRef } from "react";
import { useT } from "../i18n";
import { DropMenu, MenuItem } from "./ContextMenu";
import { Icon } from "./Icon";
import { Presence } from "./Presence";
import { useSpinSync } from "./spinSync";

/*
 * Form pieces for the module pages (scheduled tasks, settings): grouped sections of name / value
 * rows, buttons in four weights, menus for choices, a switch, and the in-place stop that stands in
 * for a confirmation dialog.
 */

type Tone = "primary" | "secondary" | "ghost" | "danger";

const TONE: Record<Tone, string> = {
  primary: "bg-accent text-on-accent hover:opacity-90",
  secondary: "bg-fill2 text-text hover:bg-sel",
  ghost: "text-text2 hover:bg-fill hover:text-text",
  danger: "bg-err text-on-accent hover:opacity-90",
};

export function Button({
  children,
  tone = "secondary",
  icon,
  disabled,
  onClick,
  label,
}: {
  children?: ReactNode;
  tone?: Tone;
  icon?: LucideIcon | undefined;
  disabled?: boolean | undefined;
  onClick: (e: MouseEvent) => void;
  /** For icon-only buttons. */
  label?: string | undefined;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`no-drag flex h-button shrink-0 items-center gap-tight rounded-item px-1 text-small whitespace-nowrap outline-none in-[.rounded-composer]:rounded-pill focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40 disabled:hover:opacity-40 ${TONE[tone]} ${children ? "px-2" : "w-button justify-center"}`}
    >
      {icon && <Icon icon={icon} />}
      {children}
    </button>
  );
}

/** A grouped section: an optional small title above a surface with hairline-separated rows. */
export function Section({ title, children, end }: { title?: ReactNode; children: ReactNode; end?: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      {(title || end) && (
        <div className="flex min-h-hit items-center justify-between gap-1 px-1">
          {title && <h2 className="m-0 min-w-0 truncate text-small font-semibold text-text2">{title}</h2>}
          {end}
        </div>
      )}
      <div className="flex flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface shadow-raised">{children}</div>
    </section>
  );
}

/** A choice drawn as our own menu (Base UI): the button shows the current value. */
export function Select<T extends string | number>({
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
  if (disabled) return <span className="text-text2">{name(value)}</span>;
  return (
    <DropMenu
      label={label}
      align="end"
      className="flex h-field max-w-full min-w-0 items-center gap-tight rounded-item px-1 text-base text-text hover:bg-fill"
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

export function TextField({
  ref,
  invalid = false,
  numeric = false,
  secret = false,
  onEnter,
  value,
  onChange,
  label,
  placeholder,
  mono = false,
  autoFocus = false,
  type = "text",
  maxLength,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  ref?: Ref<HTMLInputElement>;
  invalid?: boolean;
  numeric?: boolean;
  secret?: boolean;
  onEnter?: () => void;
  placeholder?: string;
  mono?: boolean;
  autoFocus?: boolean;
  type?: string;
  maxLength?: number;
  disabled?: boolean;
}) {
  return (
    <input
      ref={ref}
      maxLength={maxLength}
      type={secret ? "password" : type}
      inputMode={numeric ? "numeric" : undefined}
      aria-invalid={invalid || undefined}
      onKeyDown={(e) => {
        if (onEnter && e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onEnter();
        }
      }}
      value={value}
      aria-label={label}
      // design-lint: allow H13 (pairing link and provider examples, states §4)
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      autoComplete="off"
      // biome-ignore lint/a11y/noAutofocus: the form opens to type its first field
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
      className={`h-field w-full min-w-0 rounded-item bg-fill px-1 text-base text-text inset-ring inset-ring-hair outline-none focus:inset-ring-ring aria-invalid:inset-ring-err placeholder:text-text3 disabled:opacity-60 ${onEnter ? "flex-1" : ""} ${mono || secret ? "font-mono text-code" : ""}`}
    />
  );
}

export function TextArea({
  onBlur,
  onFocus,
  value,
  onChange,
  label,
  rows = 4,
  grow = false,
  placeholder,
  invalid = false,
  mono = false,
  readOnly = false,
  onKeyDown,
}: {
  placeholder?: string;
  invalid?: boolean;
  mono?: boolean;
  /** Sent, or not to be changed now: dimmed as a disabled field, but it keeps the focus. */
  readOnly?: boolean;
  onKeyDown?: (e: ReactKeyboardEvent) => void;
  onBlur?: React.FocusEventHandler<HTMLTextAreaElement>;
  onFocus?: React.FocusEventHandler<HTMLTextAreaElement>;
  value: string;
  onChange: (v: string) => void;
  label: string;
  rows?: number;
  grow?: boolean;
}) {
  const size = grow ? "grow-field block min-h-field max-h-composer-max py-tight text-base" : mono ? "py-tight font-mono text-code whitespace-pre" : "py-1 text-chat";
  return (
    <textarea
      onBlur={onBlur}
      onFocus={onFocus}
      value={value}
      aria-label={label}
      rows={rows}
      // design-lint: allow H13 (provider examples, states §4)
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      spellCheck={mono ? false : undefined}
      autoComplete={mono ? "off" : undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      readOnly={readOnly}
      className={`w-full min-w-0 resize-none rounded-item bg-fill px-1 text-text inset-ring inset-ring-hair outline-none focus:inset-ring-ring aria-invalid:inset-ring-err placeholder:text-text3 read-only:opacity-60 ${size}`}
    />
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <BaseSwitch.Root
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      aria-label={label}
      className="switch relative flex h-switch-h w-switch shrink-0 items-center rounded-pill bg-fill2 outline-none focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-system-accent"
    >
      <BaseSwitch.Thumb className="switch-knob size-knob rounded-pill bg-knob shadow-xs" />
    </BaseSwitch.Root>
  );
}

/** Two to four choices side by side in one pill; `count`: how many there are of each, after its name. */
export function Segmented<T extends string>({
  value,
  options,
  name,
  count,
  onChange,
  label,
}: {
  value: T;
  options: readonly T[];
  name: (v: T) => string;
  count?: (v: T) => number;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="segmented no-drag flex shrink-0 items-center rounded-field bg-fill">
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control; native radios cannot be styled as one pill.
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={value === o}
          onClick={() => onChange(o)}
          className={`flex h-hit items-center rounded-item px-1 text-small whitespace-nowrap outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${value === o ? "bg-surface text-text shadow-xs" : "text-text2 hover:text-text"}`}
        >
          {name(o)}
          {count && count(o) > 0 && <span className="pl-tight text-text3 tabular-nums">{count(o)}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * The in-place stop (addition 4): where the button was, one line saying what will be lost, the action in
 * red and Cancel. Esc or a click anywhere else is Cancel too. `primary` for a confirmation that loses
 * nothing (a fork); `spread` puts the buttons at the far end of a wide bar.
 */
export function Stop({
  text,
  action,
  onConfirm,
  onCancel,
  tone = "danger",
  spread = false,
  extra,
}: {
  text: string;
  action: string;
  onConfirm: () => void;
  onCancel: () => void;
  tone?: "danger" | "primary";
  spread?: boolean;
  /** A choice that goes with the action (a rewind's “Roll back file changes too”), between the text and the buttons. */
  extra?: ReactNode;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    // Covered (inert under an enlarged panel, files.md §1) it is out of reach: it takes neither a click elsewhere nor Esc.
    const covered = () => !ref.current || ref.current.closest("[inert]") !== null;
    const away = (e: PointerEvent) => {
      if (!covered() && !ref.current?.contains(e.target as Node)) cancel.current();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !covered()) {
        e.preventDefault();
        cancel.current();
      }
    };
    ref.current?.querySelector<HTMLButtonElement>("[data-stop-ok]")?.focus();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc, true);
    };
  }, []);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own border and legend; this is one line in a bar.
    <div ref={ref} role="group" aria-label={text} className={`flex min-w-0 items-center gap-1 ${spread ? "flex-1" : ""}`}>
      <span className={`min-w-0 truncate text-base text-text2 ${spread ? "flex-1" : ""}`}>{text}</span>
      {extra}
      {spread && (
        <Button tone="ghost" onClick={onCancel}>
          {t("tasks.cancel")}
        </Button>
      )}
      <button
        type="button"
        data-stop-ok
        onClick={onConfirm}
        className={`no-drag flex h-button shrink-0 items-center rounded-item px-2 text-small outline-none hover:opacity-90 in-[.rounded-composer]:rounded-pill focus-visible:ring-2 focus-visible:ring-ring ${tone === "danger" ? "bg-err text-on-accent" : "bg-accent text-on-accent"}`}
      >
        {action}
      </button>
      {!spread && (
        <Button tone="ghost" onClick={onCancel}>
          {t("tasks.cancel")}
        </Button>
      )}
    </div>
  );
}

/** A result dot: Succeeded green, Failed red, Running the running spinner, Skipped / Unknown hollow. */
export function ResultDot({ result }: { result: "ok" | "failed" | "running" | "skipped" | "offline" | null }) {
  const ref = useSpinSync(result === "running");
  if (!result) return <span className="dot invisible" aria-hidden="true" />;
  return <span ref={ref} className="dot" data-result={result} aria-hidden="true" />;
}

export function FormHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="col-span-2 flex min-h-field items-center justify-between gap-2 pb-1">
      <h2 className="m-0 min-w-0 truncate text-small font-semibold text-text">{title}</h2>
      {children}
    </div>
  );
}

/** One row of the form: its name in the column as wide as the longest name, then what is set; a hairline under it but the last. */
export function Field({ label, error, last = false, children }: { label: string; error?: string | null; last?: boolean; children: ReactNode }) {
  return (
    <div className={`col-span-2 grid min-h-option grid-cols-subgrid items-center py-tight ${last ? "" : "border-b border-hair2"}`}>
      <span className="text-small text-text2">{label}</span>
      <span className="flex min-w-0 items-center gap-1">{children}</span>
      <Presence className="error-in col-start-2">
        {error && (
          <span data-form-error="" role="alert" className="col-start-2 pt-tight text-caption text-err wrap-anywhere">
            {error}
          </span>
        )}
      </Presence>
    </div>
  );
}

/** A multi-line box: its name above it, the box a whole row wide. */
export function Block({ label, error = null, children }: { label: string; error?: string | null; children: ReactNode }) {
  return (
    <div className="col-span-2 flex flex-col gap-tight border-b border-hair2 py-1">
      <span className="text-small text-text2">{label}</span>
      {children}
      <Presence className="error-in">
        {error && (
          <span data-form-error="" role="alert" className="text-caption text-err wrap-anywhere">
            {error}
          </span>
        )}
      </Presence>
    </div>
  );
}

/** Editing, the red delete at the lower left; Cancel and Add / Save at the lower right. */
export function FormFoot({
  removeLabel,
  removeDisabled,
  onRemove,
  ready,
  submit,
  onClose,
  onDone,
}: {
  removeLabel?: string | null;
  removeDisabled?: boolean;
  onRemove?: () => void;
  ready: boolean;
  submit: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  return (
    <div className="col-span-2 flex items-center gap-1 pt-2">
      {removeLabel && (
        <button
          type="button"
          data-remove=""
          disabled={removeDisabled}
          onClick={onRemove}
          className="flex h-button items-center rounded-item px-1 text-small text-err outline-none enabled:hover:bg-fill disabled:opacity-40 focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          {removeLabel}
        </button>
      )}
      <span className="flex-1" />
      <Button tone="ghost" onClick={onClose}>
        {t("tasks.cancel")}
      </Button>
      <Button tone="primary" disabled={!ready} onClick={onDone}>
        {submit}
      </Button>
    </div>
  );
}
