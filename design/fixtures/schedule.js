// @ts-check
/**
 * Scheduled tasks: when a rule runs next, how it reads, and what the task list does with a task.
 *
 * The hub stores and runs tasks. The desktop renderer simulates it with these pure functions.
 * The caller supplies the sample's `now`. Nothing here reads the clock.
 *
 * A rule is one of: every day at a time, every weekday at a time, some days of the week at a time,
 * every N minutes or hours, once at a moment, or a cron expression (minute hour day month weekday).
 * Every rule but cron becomes the same matcher a cron expression does, so they share one search.
 */

import { connectionOf, createSession, setPhase } from "./attention.js";
import { freshTarget, projectOf, withWorktree } from "./targets.js";

/** @typedef {import("./attention.js").Agent} Agent */
/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Worktree} Worktree */
/** @typedef {{ machine: string, project: string, worktree_id: string, repo: string, branch: string }} TaskFolder */

/**
 * @typedef {{ kind: "daily", time: string }
 *   | { kind: "weekdays", time: string }
 *   | { kind: "weekly", days: number[], time: string }
 *   | { kind: "every", n: number, unit: "minute" | "hour" }
 *   | { kind: "once", at: string }
 *   | { kind: "cron", expr: string }} Rule
 *
 * @typedef {TaskFolder & { kind: "new", agent: Agent, worktree: "folder" | "new", mode: string, model?: string, effort?: string, service?: string, prompt: string, attachments: string[] }
 *   | { kind: "send", session: string, prompt: string }} TaskAction
 *
 * @typedef {{ kind: "you", device: string } | { kind: "agent", session: string }} Actor
 *
 * @typedef {object} Run
 * @property {string} at
 * @property {"running" | "ok" | "failed" | "skipped"} result
 * @property {string} [reason]  failed: why (machine offline, the agent errored …)
 * @property {string} [session]  the session this run opened or wrote to
 *
 * @typedef {object} Task
 * @property {string} id
 * @property {string} domain
 * @property {string} name
 * @property {Rule} rule
 * @property {string} tz  IANA time zone the rule's clock times are in
 * @property {boolean} paused
 * @property {TaskAction} action
 * @property {{ by: Actor, at: string }} created
 * @property {{ by: Actor, at: string }} [changed]
 * @property {Run[]} runs  newest first
 */

/** Minute steps and hour steps the "every N" rule offers (they divide the hour and the day evenly). */
export const EVERY = { minute: [5, 10, 15, 20, 30], hour: [1, 2, 3, 4, 6, 8, 12] };

/** @param {number} from @param {number} to */
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * One cron field: `*`, numbers, ranges `a-b`, lists `a,b`, and steps on any of them (`*\/15`, `9-17/2`).
 * @param {string} field @param {number} min @param {number} max
 * @returns {number[] | null} the allowed values, or null when it does not parse
 */
function cronField(field, min, max) {
  /** @type {Set<number>} */
  const out = new Set();
  for (const part of field.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const lo = m[1] === "*" ? min : Number(m[2]);
    const hi = m[1] === "*" ? max : m[3] !== undefined ? Number(m[3]) : m[4] ? max : lo;
    const step = m[4] ? Number(m[4]) : 1;
    if (lo < min || hi > max || lo > hi || step < 1) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * @typedef {{ minutes: number[], hours: number[], dom: number[] | null, months: number[] | null, dow: number[] | null }} Matcher
 */

/** @param {string} expr @returns {Matcher | null} */
export function parseCron(expr) {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const minutes = cronField(f[0] ?? "", 0, 59);
  const hours = cronField(f[1] ?? "", 0, 23);
  const dom = cronField(f[2] ?? "", 1, 31);
  const months = cronField(f[3] ?? "", 1, 12);
  const dowRaw = cronField(f[4] ?? "", 0, 7);
  if (!minutes || !hours || !dom || !months || !dowRaw) return null;
  const dow = [...new Set(dowRaw.map((d) => d % 7))].sort((a, b) => a - b);
  return { minutes, hours, dom: f[2] === "*" ? null : dom, months: f[3] === "*" ? null : months, dow: f[4] === "*" ? null : dow };
}

/** @param {string} time "HH:mm" */
function clock(time) {
  const [h, m] = time.split(":").map(Number);
  return { h: h ?? 0, m: m ?? 0 };
}

/** @param {Rule} rule @returns {Matcher | null} */
function matcherOf(rule) {
  switch (rule.kind) {
    case "daily":
    case "weekdays":
    case "weekly": {
      const { h, m } = clock(rule.time);
      const dow = rule.kind === "daily" ? null : rule.kind === "weekdays" ? [1, 2, 3, 4, 5] : [...rule.days].sort((a, b) => a - b);
      return { minutes: [m], hours: [h], dom: null, months: null, dow };
    }
    case "every":
      return rule.unit === "minute"
        ? { minutes: range(0, 59).filter((v) => v % rule.n === 0), hours: range(0, 23), dom: null, months: null, dow: null }
        : { minutes: [0], hours: range(0, 23).filter((v) => v % rule.n === 0), dom: null, months: null, dow: null };
    case "cron":
      return parseCron(rule.expr);
    default:
      return null;
  }
}

/**
 * The calendar date and clock in a time zone.
 * @param {number} t @param {string} timeZone
 */
function zoned(t, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
  }).formatToParts(t);
  /** @param {string} type */
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { y: Number(get("year")), mo: Number(get("month")), d: Number(get("day")), h: Number(get("hour")), mi: Number(get("minute")), wd: weekday };
}

/**
 * The instant a wall-clock time in a zone falls on (DST gaps move forward, like the hub's scheduler).
 * @param {number} y @param {number} mo @param {number} d @param {number} h @param {number} mi @param {string} timeZone
 */
function instant(y, mo, d, h, mi, timeZone) {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const z = zoned(t, timeZone);
    t += wall - Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi);
  }
  return t;
}

/**
 * The next `count` times the rule fires after `nowIso` (ISO strings, oldest first).
 * @param {Rule} rule @param {string} timeZone @param {string} nowIso @param {number} [count]
 * @returns {string[]}
 */
export function nextRuns(rule, timeZone, nowIso, count = 3) {
  const now = Date.parse(nowIso);
  if (rule.kind === "once") {
    const at = Date.parse(rule.at);
    return Number.isNaN(at) || at <= now ? [] : [new Date(at).toISOString()];
  }
  const m = matcherOf(rule);
  if (!m) return [];
  const today = zoned(now, timeZone);
  /** @type {string[]} */
  const out = [];
  // Cron can say "29 February": look a little over four years ahead before giving up.
  for (let day = 0; day < 1500 && out.length < count; day++) {
    const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + day));
    const y = date.getUTCFullYear();
    const mo = date.getUTCMonth() + 1;
    const d = date.getUTCDate();
    const wd = date.getUTCDay();
    if (m.months && !m.months.includes(mo)) continue;
    const domOk = !m.dom || m.dom.includes(d);
    const dowOk = !m.dow || m.dow.includes(wd);
    // Cron: with both day fields restricted, either one is enough.
    if (m.dom && m.dow ? !(domOk || dowOk) : !(domOk && dowOk)) continue;
    for (const h of m.hours) {
      for (const mi of m.minutes) {
        const t = instant(y, mo, d, h, mi, timeZone);
        if (t > now && !out.includes(new Date(t).toISOString())) out.push(new Date(t).toISOString());
        if (out.length >= count) return out;
      }
    }
  }
  return out;
}

/** @typedef {(key: string, vars?: Record<string, string | number>) => string} Translate */

/**
 * The rule as one sentence: 「每个工作日 09:00（Asia/Shanghai）」.
 * @param {Rule} rule @param {string} timeZone @param {Translate} t @param {"zh" | "en"} lang
 */
export function describeRule(rule, timeZone, t, lang) {
  if (rule.kind === "once") return Number.isNaN(Date.parse(rule.at)) ? t("tasks.rule.invalid") : t("tasks.rule.once", { when: runTime(rule.at, timeZone, lang), tz: timeZone });
  if (rule.kind === "cron") return parseCron(rule.expr) ? t("tasks.rule.cron", { expr: rule.expr.trim(), tz: timeZone }) : t("tasks.rule.invalid");
  return describeRepeat(rule, timeZone, t);
}

/** Only translate schedules that have an exact equivalent in the task form.
 * @param {string | undefined} expr @param {string} zone @param {Translate} t */
export function describeCron(expr, zone, t) {
  const c = expr && parseCron(expr);
  if (!c || c.months || c.dom) return;
  if (c.hours.length === 1 && c.minutes.length === 1) {
    const time = `${String(c.hours[0]).padStart(2, "0")}:${String(c.minutes[0]).padStart(2, "0")}`;
    if (!c.dow || c.dow.length === 7) return describeRepeat({ kind: "daily", time }, zone, t);
    if (c.dow.join(",") === "1,2,3,4,5") return describeRepeat({ kind: "weekdays", time }, zone, t);
    return describeRepeat({ kind: "weekly", days: c.dow, time }, zone, t);
  }
  if (c.dow) return;
  const hourly = c.minutes.length === 1 && c.minutes[0] === 0;
  if (!hourly && c.hours.length !== 24) return;
  const values = hourly ? c.hours : c.minutes;
  const n = (hourly ? 24 : 60) / values.length;
  if (values.every((value, index) => value === index * n)) return describeRepeat({ kind: "every", n, unit: hourly ? "hour" : "minute" }, zone, t);
}

/** @param {Exclude<Rule,{kind:"once"|"cron"}>} rule @param {string} timeZone @param {Translate} t */
function describeRepeat(rule, timeZone, t) {
  switch (rule.kind) {
    case "daily":
      return t("tasks.rule.daily", { time: rule.time, tz: timeZone });
    case "weekdays":
      return t("tasks.rule.weekdays", { time: rule.time, tz: timeZone });
    case "weekly": {
      const days = [...rule.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => t(`tasks.day.${d}`));
      return t("tasks.rule.weekly", { days: days.join(t("tasks.day.sep")), time: rule.time, tz: timeZone });
    }
    case "every":
      if (rule.n === 1) return t(rule.unit === "minute" ? "tasks.rule.everyMinute" : "tasks.rule.everyHour");
      return t(rule.unit === "minute" ? "tasks.rule.everyMinutes" : "tasks.rule.everyHours", { n: rule.n });
  }
}

/**
 * A run time in the task's zone: 「12月8日 周一 09:00」 / "Mon, Dec 8, 09:00".
 * @param {string} iso @param {string} timeZone @param {"zh" | "en"} lang
 */
export function runTime(iso, timeZone, lang) {
  const t = Date.parse(iso);
  const z = zoned(t, timeZone);
  const hhmm = `${String(z.h).padStart(2, "0")}:${String(z.mi).padStart(2, "0")}`;
  if (lang === "zh") return `${z.mo}月${z.d}日 ${"日一二三四五六"[z.wd] ? `周${"日一二三四五六"[z.wd]}` : ""} ${hhmm}`;
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(t);
  return `${day}, ${hhmm}`;
}

// ---------------------------------------------------------------------------------------------
// What the task list does with a task. Each returns a new list; bad input returns it unchanged.

/** @param {Task[]} tasks @param {string} id @param {boolean} paused @param {Actor} by @param {string} now */
export function setPaused(tasks, id, paused, by, now) {
  return tasks.map((x) => (x.id === id ? { ...x, paused, changed: { by, at: now } } : x));
}

/**
 * A copy right after the original, paused so it does not fire twice by surprise, with no runs.
 * @param {Task[]} tasks @param {string} id @param {string} newId @param {string} name @param {Actor} by @param {string} now
 */
export function duplicateTask(tasks, id, newId, name, by, now) {
  const i = tasks.findIndex((x) => x.id === id);
  const src = tasks[i];
  if (!src) return tasks;
  /** @type {Task} */
  const copy = { ...structuredClone(src), id: newId, name, paused: true, created: { by, at: now }, runs: [] };
  delete copy.changed;
  return [...tasks.slice(0, i + 1), copy, ...tasks.slice(i + 1)];
}

/** @param {Task[]} tasks @param {string} id */
export function deleteTask(tasks, id) {
  return tasks.filter((x) => x.id !== id);
}

/**
 * Save the form: a new task goes to the end of its domain's list; an edited one stays in place.
 * @param {Task[]} tasks @param {Task} task @param {Actor} by @param {string} now
 */
export function saveTask(tasks, task, by, now) {
  const i = tasks.findIndex((x) => x.id === task.id);
  if (i < 0) return [...tasks, { ...task, created: { by, at: now }, runs: [] }];
  return tasks.map((x) => (x.id === task.id ? { ...task, changed: { by, at: now } } : x));
}

/** Stable within the selected device, even when two checkouts have the same display name.
 * @param {TaskFolder} folder */
export const taskFolderKey = (folder) => JSON.stringify([folder.project, folder.worktree_id]);

/** Only unnumbered sample checkouts created during a preview use their path as an id.
 * @param {Worktree} tree @returns {TaskFolder} */
function taskTarget(tree) {
  const { machine, repo, branch } = tree;
  return { machine, project: tree.project ?? repo, worktree_id: tree.id ?? tree.path, repo, branch };
}

/** @param {Snapshot} snap @param {string} machine */
export function taskFolders(snap, machine) {
  return snap.worktrees
    .filter((w) => w.machine === machine)
    .map((w) => {
      const target = taskTarget(w);
      return { target, key: taskFolderKey(target), label: w.main ? w.repo : `${w.repo} · ${w.branch}` };
    });
}

/** @param {Snapshot} snap @param {string} machine @returns {TaskFolder} */
export function defaultTaskFolder(snap, machine) {
  const tree = snap.worktrees.find((w) => w.machine === machine && w.main) ?? snap.worktrees.find((w) => w.machine === machine);
  return tree ? taskTarget(tree) : { machine, project: "", worktree_id: "", repo: "", branch: "" };
}

/**
 * Resolve the saved identities again at run time. The task's cached names may be stale.
 * @param {Snapshot} snap @param {string} task @param {string} title @param {Extract<TaskAction, { kind: "new" }>} action
 */
function startTaskSession(snap, task, title, action) {
  const key = taskFolderKey(action);
  const tree = snap.worktrees.find((w) => w.machine === action.machine && taskFolderKey(taskTarget(w)) === key);
  if (!tree) return null;
  const taken = new Set([...snap.sessions, ...snap.archived].map((x) => x.id));
  let n = taken.size + 1;
  while (taken.has(`n${n}`)) n += 1;
  const { machine, repo, project } = tree;
  let branch = tree.branch;
  if (action.worktree === "new") {
    const source = projectOf(snap, tree);
    if (!source?.git) return null;
    branch = `cove/${task}-${n}`;
    const target = freshTarget(snap, source, { mode: "new", name: branch.replaceAll("/", "-"), branch, base: tree.branch });
    snap = withWorktree(snap, target);
  }
  const session = `n${n}`;
  const next = createSession(snap, { id: session, machine, repo, ...(project !== undefined ? { project } : {}), branch, agent: action.agent, title, task });
  return { snap: next, session };
}

/**
 * Both previews run against the same checkout. Missing targets and offline devices leave the snapshot alone.
 * @param {Snapshot} snap @param {Task[]} tasks @param {Task} task @param {import("../strings/format.js").Translate} t
 */
export function runTask(snap, tasks, task, t) {
  const { id, action } = task;
  const now = snap.now;
  /** @param {string} reason */
  const failed = (reason) => {
    /** @type {Run} */
    const run = { at: now, result: "failed", reason };
    return { snap, tasks: tasks.map((x) => (x.id === id ? { ...x, runs: [run, ...x.runs] } : x)) };
  };
  if (lastResult(task) === "running") return { snap, tasks: runNow(tasks, id, now).tasks };
  const machine = runMachine(snap, task);
  if (machine !== undefined && connectionOf(snap, machine) !== "online") return failed(t("conn.deviceOffline"));
  if (action.kind === "send") return { snap: setPhase(snap, action.session, "running"), tasks: runNow(tasks, id, now, action.session).tasks };
  const next = startTaskSession(snap, id, task.name, action);
  if (!next) return failed(t("tasks.folderMissing"));
  return { snap: next.snap, tasks: runNow(tasks, id, now, next.session).tasks };
}

/**
 * 「立即运行」: one run starts now. If the last run is still going, this one is skipped instead
 * (the same rule the hub applies when the schedule fires).
 * @param {Task[]} tasks @param {string} id @param {string} now @param {string} [session] the session the run opened or wrote to
 * @returns {{ tasks: Task[], run: Run | null }}
 */
export function runNow(tasks, id, now, session) {
  const task = tasks.find((x) => x.id === id);
  if (!task) return { tasks, run: null };
  const busy = task.runs[0]?.result === "running";
  /** @type {Run} */
  const run = busy ? { at: now, result: "skipped" } : { at: now, result: "running", ...(session ? { session } : {}) };
  return { tasks: tasks.map((x) => (x.id === id ? { ...x, runs: [run, ...x.runs] } : x)), run };
}

/**
 * The device a run goes to: the task's own when it opens a new session, the one its session is on when
 * it sends a message (`undefined` once that session is gone). A run on an offline device fails at once.
 * @param {import("./attention.js").Snapshot} snap
 * @param {Task} task
 * @returns {string | undefined}
 */
export function runMachine(snap, task) {
  const a = task.action;
  if (a.kind === "new") return a.machine;
  return [...snap.sessions, ...snap.archived].find((x) => x.id === a.session)?.machine;
}

/** The status dot of the last run: the color only means something for success and failure. @param {Task} task */
export function lastResult(task) {
  return task.runs[0]?.result ?? null;
}

/**
 * Tasks whose last run failed and that nobody has looked at since (the red dot on the desktop rail's
 * 定时任务, modules §1). `seen` maps a task id to the start time of the last run seen on its page.
 * @param {Task[]} tasks
 * @param {Record<string, string>} seen
 * @returns {Task[]}
 */
export function unseenFailures(tasks, seen) {
  return tasks.filter((task) => task.runs[0]?.result === "failed" && seen[task.id] !== task.runs[0].at);
}
