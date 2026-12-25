import type { ReactNode } from "react";
import { useState } from "react";
import { useT } from "../i18n";
import { describeRule, EVERY, localTime, nextRuns, parseCron, type Rule, type Translate } from "../shared";
import { useStore } from "../store";
import { Select, TextField } from "../ui/Form";

export const KINDS = ["daily", "weekdays", "weekly", "every", "once", "cron"] as const;
const ZONES = ["Asia/Shanghai", "UTC", "Europe/London", "America/New_York", "America/Los_Angeles"];
/** Monday first, as the week reads in both languages here. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

const time = (rule: Rule) => ("time" in rule ? rule.time : "09:00");

/** A rule of another kind that keeps what it can (the clock time) from the one before; a single time starts tomorrow. */
export function switchKind(rule: Rule, kind: Rule["kind"], tz: string, now: string): Rule {
  switch (kind) {
    case "daily":
    case "weekdays":
      return { kind, time: time(rule) };
    case "weekly":
      return { kind, days: [1], time: time(rule) };
    case "every":
      return { kind, minutes: 60 };
    case "once":
      return { kind, at: localTime(nextRuns({ kind: "daily", time: time(rule) }, tz, now, 2)[1] ?? now, tz) };
    case "cron":
      return { kind, expr: "0 9 * * 1-5" };
  }
}

/** Whether the rule can be asked about at all; whether its time ever comes is the hub's to say. */
export const isRule = (rule: Rule) => (rule.kind === "cron" ? parseCron(rule.expr) !== null : rule.kind !== "weekly" || rule.days.length > 0);

const everyName = (t: Translate) => (minutes: number) => describeRule({ kind: "every", minutes }, "UTC", t);

export function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child (a menu button, a field, a switch)
    <label className={`flex min-h-option gap-2 px-2 ${wide ? "flex-col gap-1 py-1" : "items-center py-tight"}`}>
      <span className="w-label shrink-0 text-base text-text narrow:w-auto narrow:max-w-label">{label}</span>
      <span className={`flex min-w-0 flex-1 items-center gap-1 ${wide ? "" : "justify-end"}`}>{children}</span>
    </label>
  );
}

/**
 * The fields of the chosen repeat. The time zone goes on the time's row (09:00 Asia/Shanghai), so
 * the whole “Time” section stays short enough to show first message on the first screen; every-N has none.
 */
export function RuleFields({ rule, tz, onChange, onZone }: { rule: Rule; tz: string; onChange: (rule: Rule) => void; onZone: (tz: string) => void }) {
  const t = useT();
  const local = useStore((s) => s.snap.time_zone);
  const zone = <Select label={t("tasks.tz")} value={tz} options={[...new Set([local, ...ZONES, tz])]} name={(z) => z} onChange={onZone} />;
  switch (rule.kind) {
    case "daily":
    case "weekdays":
      return (
        <Field label={t("tasks.at")}>
          <TimeInput value={rule.time} onChange={(time) => onChange({ ...rule, time })} label={t("tasks.at")} />
          {zone}
        </Field>
      );
    case "weekly":
      return (
        <>
          <Field label={t("tasks.days")}>
            {/* biome-ignore lint/a11y/useSemanticElements: seven toggles in a row */}
            <div role="group" aria-label={t("tasks.days")} className="flex gap-tight">
              {WEEK.map((d) => {
                const on = rule.days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onChange({ ...rule, days: on ? rule.days.filter((x) => x !== d) : [...rule.days, d] })}
                    className={`flex size-hit items-center justify-center rounded-pill text-caption outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${on ? "bg-accent text-on-accent" : "bg-fill text-text2 hover:text-text"}`}
                  >
                    {t(`tasks.day.${d}`)}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label={t("tasks.at")}>
            <TimeInput value={rule.time} onChange={(time) => onChange({ ...rule, time })} label={t("tasks.at")} />
            {zone}
          </Field>
        </>
      );
    case "every":
      return (
        <Field label={t("tasks.every")}>
          <Select
            label={t("tasks.every")}
            value={rule.minutes}
            options={EVERY.includes(rule.minutes) ? EVERY : [...EVERY, rule.minutes].sort((a, b) => a - b)}
            name={everyName(t)}
            onChange={(minutes) => onChange({ kind: "every", minutes })}
          />
        </Field>
      );
    case "once": {
      const [date = "", time = ""] = rule.at.split("T");
      return (
        <>
          <Field label={t("tasks.day_of")}>
            <input
              type="date"
              value={date}
              aria-label={t("tasks.day_of")}
              onChange={(e) => onChange({ kind: "once", at: `${e.target.value}T${time}` })}
              className="date-input h-field rounded-item bg-fill px-1 text-base text-text inset-ring inset-ring-hair outline-none focus:inset-ring-ring"
            />
          </Field>
          <Field label={t("tasks.at")}>
            <TimeInput value={time} onChange={(v) => onChange({ kind: "once", at: `${date}T${v}` })} label={t("tasks.at")} />
            {zone}
          </Field>
        </>
      );
    }
    case "cron":
      return (
        <>
          <Field label={t("tasks.cron")}>
            <TextField value={rule.expr} onChange={(expr) => onChange({ kind: "cron", expr })} label={t("tasks.cron")} mono />
          </Field>
          <Field label={t("tasks.tz")}>{zone}</Field>
        </>
      );
  }
}

/** A 24-hour clock typed as HH:MM (the same in every locale); it takes effect once it reads as a time. */
function TimeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <PatternInput value={value} pattern={/^([01]?\d|2[0-3]):[0-5]\d$/} onChange={(v) => onChange(v.padStart(5, "0"))} label={label} />;
}

/** A field that keeps what you type and passes it on only when it matches. */
function PatternInput({ value, pattern, onChange, label }: { value: string; pattern: RegExp; onChange: (v: string) => void; label: string }) {
  const [text, setText] = useState(value);
  const ok = pattern.test(text);
  return (
    <input
      type="text"
      value={text}
      aria-label={label}
      aria-invalid={!ok}
      spellCheck={false}
      onChange={(e) => {
        setText(e.target.value);
        if (pattern.test(e.target.value)) onChange(e.target.value);
      }}
      className={`h-field w-time max-w-full rounded-item bg-fill px-1 text-right text-base inset-ring inset-ring-hair outline-none focus:inset-ring-ring ${ok ? "text-text" : "text-err"}`}
    />
  );
}
