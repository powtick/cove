// @ts-check
/**
 * String lookup and time formatting for the desktop renderer.
 * Tables are design/strings/zh.json and en.json; times follow design/foundations.md §Type.
 */

/** @typedef {"zh" | "en"} Lang */
/** @typedef {{ [key: string]: string | Table }} Table */
/** @typedef {(key: string, vars?: Record<string, string | number>) => string} Translate */

/** @type {Record<Lang, string>} */
const LOCALE = { zh: "zh-CN", en: "en-US" };

/** Han, CJK punctuation and full-width forms: no space between two of these. */
const CJK = /[　-〿㐀-䶿一-鿿豈-﫿＀-￯]/;

/** @param {string | undefined} ch */
const isCjk = (ch) => ch !== undefined && CJK.test(ch);

/**
 * Fill `{name}` slots. Chinese templates put a space around a slot for Latin values
 * ("连不上 studio 的 hub"); when the value and the text on that side are both Chinese the space
 * goes ("连不上工坊的 hub").
 * @param {string} template
 * @param {Record<string, string | number>} [vars]
 */
export function fill(template, vars) {
  if (!vars) return template;
  return template.replace(/( ?)\{(\w+)\}( ?)/g, (whole, before, name, after, offset) => {
    if (!(name in vars)) return whole;
    const value = String(vars[name]);
    const keepBefore = before && !(isCjk(template[offset - 1]) && isCjk(value[0]));
    const keepAfter = after && !(isCjk(template[offset + whole.length]) && isCjk(value.at(-1)));
    return `${keepBefore ? " " : ""}${value}${keepAfter ? " " : ""}`;
  });
}

/**
 * A sentence with one slot drawn as its own element (a name with a tooltip under it): the text before
 * the value, the value, the text after, with the spacing `fill` gives the value.
 * @param {Translate} t
 * @param {string} key
 * @param {string} slot
 * @param {string} value
 * @returns {[string, string, string]}
 */
export function aroundSlot(t, key, slot, value) {
  const full = t(key, { [slot]: value });
  const lead = (t(key, { [slot]: "\u0001" }).split("\u0001")[0] ?? "").trimEnd();
  const at = full.indexOf(value, lead.length);
  return at < 0 ? [full, "", ""] : [full.slice(0, at), value, full.slice(at + value.length)];
}

/**
 * @param {Table} table
 * @returns {Translate}
 */
export function makeT(table) {
  return (key, vars) => {
    /** @type {string | Table | undefined} */
    let v = table;
    for (const part of key.split(".")) v = typeof v === "object" ? v[part] : undefined;
    return typeof v === "string" ? fill(v, vars) : key;
  };
}

/**
 * Dialogs and forms share a notification (components §13). The hub sends the selected text in
 * `preview`, while the samples have the title and prompt separately.
 * @param {Translate} t
 * @param {string} [title]
 * @param {string} [prompt]
 */
export function confirmationText(t, title, prompt) {
  const summary = title?.trim() || prompt?.trim();
  return summary ? t("notify.dialog", { title: summary }) : t("notify.waiting");
}

/**
 * The one sentence an error code reads as (states.md §1): `errors.<code>` in camelCase
 * (`agent_exited` → `errors.agentExited`). A code with no sentence reads as what failed, 「无法 + 动作」
 * (`fallback`, e.g. `errors.cannotSend`); the code itself never goes on screen (it is in the details).
 * @param {Translate} t
 * @param {string} code
 * @param {string} fallback the key of the 「无法 + 动作」 sentence for the place it is said
 * @param {Record<string, string | number>} [vars]
 */
export function errorSentence(t, code, fallback, vars) {
  const key = `errors.${code.replace(/[_-](\w)/g, (_, c) => c.toUpperCase())}`;
  const text = t(key, vars);
  return text === key ? t(fallback) : text;
}

/**
 * @param {number} t
 * @param {string} timeZone
 * @returns {number} days since epoch of the calendar day `t` falls on in `timeZone`
 */
function dayNumber(t, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(t);
  /** @param {string} type */
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day")) / 86_400_000;
}

/**
 * Last activity: under a minute "just now", under an hour "N min", same day "HH:mm", the day before
 * "yesterday", within a week the weekday, otherwise the date.
 * @param {string} iso
 * @param {string} nowIso
 * @param {Lang} lang
 * @param {Translate} t
 * @param {string} timeZone
 */
export function relativeTime(iso, nowIso, lang, t, timeZone) {
  const then = Date.parse(iso);
  const now = Date.parse(nowIso);
  const secs = Math.max(0, Math.floor((now - then) / 1000));
  if (secs < 60) return t("time.justNow");
  if (secs < 3600) return t("time.minutes", { n: Math.floor(secs / 60) });
  const days = dayNumber(now, timeZone) - dayNumber(then, timeZone);
  const locale = LOCALE[lang];
  if (days <= 0) return new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(then);
  if (days === 1) return t("time.yesterday");
  if (days < 7) return new Intl.DateTimeFormat(locale, { timeZone, weekday: "short" }).format(then);
  return new Intl.DateTimeFormat(locale, { timeZone, month: "short", day: "numeric" }).format(then);
}

/**
 * Short time for the end of a list row: "now", "3m", "2h", "1d" … "6d", then the date.
 * Measured from `iso` to `nowIso`; the date uses `timeZone`.
 * @param {string} iso
 * @param {string} nowIso
 * @param {Lang} lang
 * @param {Translate} t
 * @param {string} timeZone
 */
export function shortTime(iso, nowIso, lang, t, timeZone) {
  const secs = Math.max(0, Math.floor((Date.parse(nowIso) - Date.parse(iso)) / 1000));
  if (secs < 60) return t("time.short.now");
  if (secs < 3600) return t("time.short.m", { n: Math.floor(secs / 60) });
  if (secs < 86_400) return t("time.short.h", { n: Math.floor(secs / 3600) });
  const days = Math.floor(secs / 86_400);
  if (days < 7) return t("time.short.d", { n: days });
  const opts = lang === "zh" ? /** @type {const} */ ({ month: "numeric", day: "numeric" }) : /** @type {const} */ ({ month: "short", day: "numeric" });
  return new Intl.DateTimeFormat(LOCALE[lang], { timeZone, ...opts }).format(Date.parse(iso));
}

const verbs = new Set(["read", "edit", "move", "delete", "execute", "search", "fetch", "web_search", "task", "todo", "plan", "question"]);

/** One progress line for the current step (components §6).
 * @param {Translate} t
 * @param {{kind: string, object?: string}} step
 */
export function workingText(t, step) {
  const { kind, object } = step;
  if (kind === "copying_home") return object ? `${t("topics.homeCopying")} · ${object}` : t("topics.homeCopying");
  if (kind === "creating_session") return t("working.creating");
  if (kind === "creating_worktree" && object) return t("working.worktree", { name: object });
  if (kind === "resuming_session") return t("restore.restoring");
  if (kind === "starting") return t("working.starting", { agent: t(`agent.${object}`) });
  if (kind === "think") return t("detail.thinking");
  const verb = t(`working.${verbs.has(kind) ? kind : "other"}`);
  return object ? t("working.withObject", { verb, object }) : verb;
}

/**
 * Run timer for a working session: "0:43", "12:05", "1:02:16".
 * @param {string} sinceIso
 * @param {string} nowIso
 */
export function runTimer(sinceIso, nowIso) {
  const secs = Math.max(0, Math.floor((Date.parse(nowIso) - Date.parse(sinceIso)) / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * Wall-clock time of day, "10:02", in the snapshot's time zone (24-hour in both languages).
 * @param {string} iso
 * @param {string} timeZone
 */
export function clockTime(iso, timeZone) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(iso));
}

/**
 * A date and clock time for an exact value. Compare calendar years after converting both instants to the same zone.
 * @param {string} iso
 * @param {string} nowIso
 * @param {Lang} lang
 * @param {string} timeZone
 */
export function dateTime(iso, nowIso, lang, timeZone) {
  const then = Date.parse(iso);
  const locale = LOCALE[lang];
  const year = new Intl.DateTimeFormat(locale, { timeZone, year: "numeric" });
  const sameYear = year.format(then) === year.format(Date.parse(nowIso));
  const date = new Intl.DateTimeFormat(locale, { timeZone, year: sameYear ? undefined : "numeric", month: "short", day: "numeric" });
  return `${date.format(then)} ${clockTime(iso, timeZone)}`;
}

/**
 * How long a turn took: "2 分 14 秒" / "2m 14s"; under a minute, seconds only.
 * @param {number} seconds
 * @param {Translate} t
 */
export function duration(seconds, t) {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? t("time.dur.ms", { m, s }) : t("time.dur.s", { s });
}

/**
 * How long a tool call took: under 10 seconds with one decimal (「1.8 秒」), longer like a turn.
 * @param {number} ms
 * @param {Translate} t
 */
export function toolTime(ms, t) {
  return ms < 10_000 ? t("time.dur.s", { s: (ms / 1000).toFixed(1) }) : duration(Math.round(ms / 1000), t);
}
