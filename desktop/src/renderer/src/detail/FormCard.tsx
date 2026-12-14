import { Check, ClipboardList } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useT } from "../i18n";
import { answerOf, canSubmit, type FormField, type FormValue, fieldError, initialValues, maskSecrets, type Session } from "../shared";
import type { Card } from "../transcript";
import { Switch } from "../ui/Form";
import { Presence } from "../ui/Presence";
import { Button, type Done, Shell, useFocusOnAppear } from "./CardParts";

/**
 * A form the agent wants filled (components §8 Form, ABP `FormField`): its title, then the fields
 * drawn by type, bounds checked as they are typed (the reason in red under the field). “Submit” waits
 * until every required field is filled and nothing is out of bounds; “Deny” declines. The card grows
 * with its fields and scrolls inside the bottom area past the area's height limit.
 */
export function FormCard({ session, card, done }: { session: Session; card: Extract<Card, { kind: "form" }>; done: Done }) {
  const t = useT();
  const [values, setValues] = useState(() => initialValues(card.fields));
  const listRef = useFocusOnAppear<HTMLDivElement>(session.id, "input, [data-choice]");
  const ready = canSubmit(card.fields, values);
  const submit = () => {
    if (!ready) return;
    const raw = answerOf(card.fields, values);
    done("accept", t("form.filled", { title: card.title }), "running", maskSecrets(card.fields, raw), { kind: "form", action: "accept", values: raw });
  };
  return (
    <Shell icon={ClipboardList} kind={t("card.form")} label={card.title} fixed>
      <h3 className="m-0 min-w-0 shrink-0 truncate text-small font-semibold text-text">{card.title}</h3>
      <div ref={listRef} className="fields-scroll -mx-tight flex min-h-0 flex-col gap-2 overflow-y-auto px-tight pt-tight pb-2">
        {card.fields.map((f) => (
          <Field key={f.id} field={f} value={values[f.id]} onChange={(v) => setValues({ ...values, [f.id]: v })} onEnter={submit} />
        ))}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-button-gap">
        <Button onClick={() => done("decline", t("detail.denied"), "stopped", undefined, { kind: "form", action: "decline" })}>{t("detail.deny")}</Button>
        <Button primary disabled={!ready} onClick={submit}>
          {t("detail.submit")}
        </Button>
      </div>
    </Shell>
  );
}

const fieldBox = "h-field rounded-field bg-fill px-2 text-small text-text outline-none focus:inset-ring focus:inset-ring-ring aria-invalid:inset-ring aria-invalid:inset-ring-err";

/** The label (“Optional” after it when it may stay empty), the agent's note and what is wrong with the value, drawn the same way whatever the control is. */
type Around = { id: string; label: ReactNode; note: ReactNode; problem: ReactNode };

/** One field: its control by type, with the label, the note and the problem around it. */
function Field({ field, value, onChange, onEnter }: { field: FormField; value: FormValue | undefined; onChange: (v: FormValue) => void; onEnter: () => void }) {
  const t = useT();
  const id = useId();
  const error = fieldError(field, value);
  const message = error ? t(`form.${error.key}`, error.vars) : null;
  const note = field.description ? <span className="text-caption text-text3">{field.description}</span> : null;
  if (field.type === "boolean")
    return (
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-small text-text">{field.label}</span>
          {note}
        </span>
        <Switch checked={value === true} onChange={onChange} label={field.label} />
      </div>
    );
  const label = (
    <span className="flex min-w-0 items-baseline gap-1">
      <span id={`${id}-label`} className="text-small text-text">
        {field.label}
      </span>
      {!field.required && <span className="text-caption text-text3">{t("form.optional")}</span>}
    </span>
  );
  const problem = (
    <Presence className="error-in [--error-gap:var(--spacing-tight)]">
      {message && (
        <span id={`${id}-error`} className="text-caption text-err">
          {message}
        </span>
      )}
    </Presence>
  );
  const around: Around = { id, label, note, problem };
  if (field.type === "choice" || field.type === "multi_choice") return <ChoiceField field={field} value={value} onChange={onChange} around={around} />;
  return <TextField field={field} value={value} message={message} onChange={onChange} onEnter={onEnter} around={around} />;
}

/** A choice between the agent's own values: one whole-row block each, several of them when the field takes several. */
function ChoiceField({ field, value, onChange, around }: { field: FormField; value: FormValue | undefined; onChange: (v: FormValue) => void; around: Around }) {
  const multi = field.type === "multi_choice";
  const picked = Array.isArray(value) ? value : typeof value === "string" && value !== "" ? [value] : [];
  const toggle = (v: string) => onChange(multi ? (picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]) : v);
  return (
    <div className="flex flex-col gap-tight">
      {around.label}
      {around.note}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or checkbox (or their group), chosen at run time. */}
      <div role={multi ? "group" : "radiogroup"} aria-labelledby={`${around.id}-label`} className="flex flex-col gap-tight">
        {(field.choices ?? []).map((c) => (
          <Choice key={c.value} kind={multi ? "checkbox" : "radio"} checked={picked.includes(c.value)} label={c.label ?? c.value} onClick={() => toggle(c.value)} />
        ))}
      </div>
      {around.problem}
    </div>
  );
}

/** A written field: one line, narrow and tabular for a number, a password box when the value is a secret. Enter submits the form. */
function TextField({
  field,
  value,
  message,
  onChange,
  onEnter,
  around,
}: {
  field: FormField;
  value: FormValue | undefined;
  message: string | null;
  onChange: (v: FormValue) => void;
  onEnter: () => void;
  around: Around;
}) {
  const numeric = field.type === "number" || field.type === "integer";
  return (
    <div className="flex flex-col gap-tight">
      <label htmlFor={around.id} className="flex flex-col">
        {around.label}
        {around.note}
      </label>
      <input
        id={around.id}
        type={field.secret ? "password" : "text"}
        inputMode={numeric ? (field.type === "integer" ? "numeric" : "decimal") : undefined}
        autoComplete="off"
        spellCheck={false}
        value={typeof value === "string" ? value : ""}
        aria-invalid={message ? true : undefined}
        aria-describedby={message ? `${around.id}-error` : undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter();
        }}
        className={`${fieldBox} ${numeric ? "w-label tabular-nums" : "w-full"} ${field.secret ? "font-mono" : ""}`}
      />
      {around.problem}
    </div>
  );
}

/** A form's choice: a whole-row block, circle or box on the left; a neutral selection background and filled mark when picked (foundations §Colors). */
function Choice({ kind, checked, label, onClick }: { kind: "radio" | "checkbox"; checked: boolean; label: string; onClick: () => void }) {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or checkbox (or their group), chosen at run time.
    <button
      type="button"
      data-choice=""
      role={kind}
      aria-checked={checked}
      data-checked={checked ? "" : undefined}
      onClick={onClick}
      className="option-box flex min-h-field w-full items-center gap-2 rounded-menu px-2 py-tight text-left text-small text-text outline-none hover:bg-fill focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="choice-mark" data-kind={kind} data-checked={checked ? "" : undefined} aria-hidden="true">
        {kind === "checkbox" && checked && <Check className="size-icon-sm" strokeWidth={3} />}
      </span>
      <span className="min-w-0">{label}</span>
    </button>
  );
}
