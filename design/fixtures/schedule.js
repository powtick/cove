// @ts-check
/**
 * Scheduled tasks, “Automations” on screen (modules §2): when a rule runs next, how it reads, and what is done to a
 * task.
 *
 * In the App the hub stores, times and runs tasks (docs/architecture/schedules.md). The desktop preview stands in for
 * it with these pure functions. The caller supplies the sample's `now`; nothing here reads the clock.
 *
 * Every rule but “once” becomes the matcher a cron expression does (minute hour day month weekday), so they share one
 * search and one way to read a cron that says something simpler.
 */

import { connectionOf, createSession, setPhase } from "./attention.js";
import { checkoutTarget, freshTarget, inProject, isMain, mainTarget, projectOf, withWorktree } from "./targets.js";

/** @typedef {import("./attention.js").Agent} Agent */
/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./targets.js").Target} Target */
/** @typedef {"zh" | "en"} Lang */
/** @typedef {(key: string, vars?: Record<string, string | number>) => string} Translate */

/**
 * As the hub writes it (`Rule` in api.md). Clock times are local to the task's zone.
 * @typedef {{ kind: "daily", time: string }
 *   | { kind: "weekdays", time: string }
 *   | { kind: "weekly", days: number[], time: string }
 *   | { kind: "every", minutes: number }
 *   | { kind: "once", at: string }
 *   | { kind: "cron", expr: string }} Rule
 *
 * @typedef {{ name: string, ref?: string, as?: "image" | "attachment" }} TaskFile
 *
 * Where a task works, by ids: names, branches and folders are read from the snapshot, so none of them goes stale.
 * Without `worktree_id`: a plain folder. `subdir`: a folder inside, from the command line.
 * @typedef {{ machine: string, project: string, worktree_id?: string, subdir?: string }} TaskFolder
 *
 * `config`: the launch settings by the agent's own option ids (`mode`, `model`, `effort` …). `own`: a new worktree
 * each time.
 * @typedef {TaskFolder & { kind: "new", agent: Agent, own: boolean, service?: string, config: Record<string, string>, prompt: string, attachments: TaskFile[] }} NewAction
 * @typedef {NewAction | { kind: "send", session: string, topic?:string, prompt: string, attachments: TaskFile[] }} TaskAction
 *
 * @typedef {object} Run
 * @property {string} id
 * @property {string} at  when it was due
 * @property {"queued" | "running" | "ok" | "failed" | "stopped" | "skipped"} state
 * @property {"schedule" | "manual" | "event"} by
 * @property {{id:string,title:string,count:number}} [event]
 * @property {string} [reason]  a code: why it failed, stopped or was skipped
 * @property {string} [note]  what came of it: the answer's first sentence, a command's last line, what went wrong
 * @property {number} [exit]  a command's exit code
 * @property {string} [session]  the session this run opened or wrote to
 * @property {number} [took]  seconds
 *
 * @typedef {object} Task
 * @property {string} id
 * @property {string} domain
 * @property {string} name
 * @property {Rule} rule
 * @property {{plugin:string,types:string[],account?:string|undefined,unavailable?:boolean|undefined,sources?:{id:string,name:string,account?:string|undefined}[]|undefined}|undefined} [event]
 * @property {string} tz  IANA time zone the rule's clock times are in
 * @property {boolean} paused
 * @property {TaskAction} action
 * @property {number} parallel  how many of its runs may go on at once
 * @property {"queue" | "skip"} full  whether a time that comes while that many go on waits or is left out
 * @property {boolean} closes  whether a session it opened is closed once its run succeeded
 * @property {boolean} same  whether all its runs go on in one session
 * @property {boolean} [quiet]  a run that went well stays out of the inbox and rings nobody
 * @property {Run[]} runs  the latest, newest first
 * @property {number} queued  how many wait for an earlier one
 * @property {boolean} [failed]  its latest failure has not been looked at
 * @property {string} [next]  the next run, as the hub has it
 * @property {number} [version]  the hub's, for saving over exactly what was read
 */

/** Minute and hour steps the “every” rule offers, in minutes: they divide the hour and the day evenly. */
export const EVERY = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720];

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
    case "every": {
      const n = rule.minutes;
      return n < 60
        ? { minutes: range(0, 59).filter((v) => v % n === 0), hours: range(0, 23), dom: null, months: null, dow: null }
        : { minutes: [0], hours: range(0, 23).filter((v) => (v * 60) % n === 0), dom: null, months: null, dow: null };
    }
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
 * @param {number} wall the wall clock read as UTC @param {string} timeZone
 */
function instant(wall, timeZone) {
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const z = zoned(t, timeZone);
    t += wall - Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi);
  }
  return t;
}

const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");

/** A moment as a “once” rule writes it: `YYYY-MM-DDTHH:MM` in the zone. @param {string} iso @param {string} timeZone */
export function localTime(iso, timeZone) {
  const z = zoned(Date.parse(iso), timeZone);
  return `${z.y}-${pad(z.mo)}-${pad(z.d)}T${pad(z.h)}:${pad(z.mi)}`;
}

/**
 * The next `count` times the rule fires after `nowIso` (ISO strings, oldest first).
 * @param {Rule} rule @param {string} timeZone @param {string} nowIso @param {number} [count]
 * @returns {string[]}
 */
export function nextRuns(rule, timeZone, nowIso, count = 3) {
  const now = Date.parse(nowIso);
  if (rule.kind === "once") {
    const wall = Date.parse(`${rule.at}:00Z`);
    const at = Number.isNaN(wall) ? Number.NaN : instant(wall, timeZone);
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
    if (m.months && !m.months.includes(date.getUTCMonth() + 1)) continue;
    const domOk = !m.dom || m.dom.includes(date.getUTCDate());
    const dowOk = !m.dow || m.dow.includes(date.getUTCDay());
    // Cron: with both day fields restricted, either one is enough.
    if (m.dom && m.dow ? !(domOk || dowOk) : !(domOk && dowOk)) continue;
    for (const h of m.hours) {
      for (const mi of m.minutes) {
        const at = instant(date.getTime() + (h * 60 + mi) * 60_000, timeZone);
        if (at > now && !out.includes(new Date(at).toISOString())) out.push(new Date(at).toISOString());
        if (out.length >= count) return out;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// How a rule and a time read (design/usecases/schedule-text.json, shared with iOS).

/** A cron that is one of the simpler rules, as that rule; else undefined. @param {string} expr @returns {Rule | undefined} */
function simpler(expr) {
  const c = parseCron(expr);
  if (!c || c.months || c.dom) return undefined;
  if (c.hours.length === 1 && c.minutes.length === 1) {
    const time = `${pad(c.hours[0] ?? 0)}:${pad(c.minutes[0] ?? 0)}`;
    if (!c.dow || c.dow.length === 7) return { kind: "daily", time };
    return c.dow.join(",") === "1,2,3,4,5" ? { kind: "weekdays", time } : { kind: "weekly", days: c.dow, time };
  }
  if (c.dow) return undefined;
  const hourly = c.minutes.length === 1 && c.minutes[0] === 0;
  if (!hourly && c.hours.length !== 24) return undefined;
  const values = hourly ? c.hours : c.minutes;
  const n = (hourly ? 24 : 60) / values.length;
  return values.every((value, index) => value === index * n) ? { kind: "every", minutes: hourly ? n * 60 : n } : undefined;
}

/** Monday first. @param {number[]} days @param {Translate} t */
const dayNames = (days, t) =>
  [...days]
    .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
    .map((d) => t(`tasks.day.${d}`))
    .join(t("tasks.day.sep"));

/** 「12月8日 周一」 / "Mon, Dec 8". @param {{ mo: number, d: number, wd: number }} z @param {Translate} t */
const dateText = (z, t) => t("tasks.date", { month: t(`tasks.month.${z.mo}`), day: z.d, weekday: t(`tasks.day.${z.wd}`) });

/** The parts of a “once” rule's local time; null when it does not read as one. @param {string} at */
function localParts(at) {
  const wall = Date.parse(`${at}:00Z`);
  return Number.isNaN(wall) ? null : { ...zoned(wall, "UTC"), time: at.slice(11) };
}

/**
 * The rule as one sentence: 「每个工作日 09:00」; its zone follows only when it is not `local`, this device's own.
 * @param {Rule} rule @param {string} timeZone @param {Translate} t @param {string} [local]
 */
export function describeRule(rule, timeZone, t, local) {
  const said = rule.kind === "cron" ? (simpler(rule.expr) ?? rule) : rule;
  const zone = (/** @type {string} */ text) => (timeZone === local ? text : t("tasks.rule.zoned", { rule: text, tz: timeZone }));
  switch (said.kind) {
    case "daily":
    case "weekdays":
      return zone(t(`tasks.rule.${said.kind}`, { time: said.time }));
    case "weekly":
      return zone(t("tasks.rule.weekly", { days: dayNames(said.days, t), time: said.time }));
    case "every":
      return everyText("rule", said.minutes, t);
    case "once": {
      const z = localParts(said.at);
      return z ? t("tasks.rule.once", { when: zone(t("tasks.when", { date: dateText(z, t), time: z.time })) }) : t("tasks.rule.invalid");
    }
    default:
      return parseCron(said.expr) ? zone(t("tasks.rule.cron", { expr: said.expr.trim() })) : t("tasks.rule.invalid");
  }
}

/** The rule in a list row: 「工作日 09:00」 / "Weekdays 09:00". @param {Rule} rule @param {Translate} t */
export function shortRule(rule, t) {
  const said = rule.kind === "cron" ? (simpler(rule.expr) ?? rule) : rule;
  switch (said.kind) {
    case "daily":
    case "weekdays":
      return t(`tasks.short.${said.kind}`, { time: said.time });
    case "weekly":
      return t("tasks.short.weekly", { days: dayNames(said.days, t), time: said.time });
    case "every":
      return everyText("short", said.minutes, t);
    case "once": {
      const z = localParts(said.at);
      return z ? t("tasks.short.once", { month: t(`tasks.month.${z.mo}`), day: z.d, time: z.time }) : t("tasks.rule.invalid");
    }
    default:
      return parseCron(said.expr) ? t("tasks.short.cron") : t("tasks.rule.invalid");
  }
}

/** @param {"rule" | "short"} form @param {number} minutes @param {Translate} t */
function everyText(form, minutes, t) {
  const hours = minutes % 60 === 0;
  const n = hours ? minutes / 60 : minutes;
  const unit = hours ? "Hour" : "Minute";
  return n === 1 ? t(`tasks.${form}.every${unit}`) : t(`tasks.${form}.every${unit}s`, { n });
}

/** What an agent scheduled in its own session, when a sentence says it exactly.
 * @param {string | undefined} expr @param {string} zone @param {Translate} t */
export function describeCron(expr, zone, t) {
  const rule = expr && simpler(expr);
  return rule ? describeRule(rule, zone, t) : undefined;
}

/** A run time in the zone: 「12月8日 周一 09:00」 / "Mon, Dec 8, 09:00". @param {string} iso @param {string} timeZone @param {Translate} t */
export function runTime(iso, timeZone, t) {
  const z = zoned(Date.parse(iso), timeZone);
  return t("tasks.when", { date: dateText(z, t), time: `${pad(z.h)}:${pad(z.mi)}` });
}

/**
 * A run time next to now: 「今天 16:46」「昨天 09:00」「周一 09:00」, the date once it is a week away.
 * @param {string} iso @param {string} nowIso @param {string} timeZone @param {Translate} t
 */
export function nearTime(iso, nowIso, timeZone, t) {
  const z = zoned(Date.parse(iso), timeZone);
  const now = zoned(Date.parse(nowIso), timeZone);
  const days = Math.round((Date.UTC(z.y, z.mo - 1, z.d) - Date.UTC(now.y, now.mo - 1, now.d)) / 86_400_000);
  const time = `${pad(z.h)}:${pad(z.mi)}`;
  const near = { "-1": "yesterday", 0: "today", 1: "tomorrow" }[days];
  if (near) return t(`tasks.near.${near}`, { time });
  if (Math.abs(days) < 7) return t("tasks.near.weekday", { weekday: t(`tasks.day.${z.wd}`), time });
  return t("tasks.short.once", { month: t(`tasks.month.${z.mo}`), day: z.d, time });
}

/** The same for something that happened: today only the time. @param {string} iso @param {string} nowIso @param {string} timeZone @param {Translate} t */
export function pastTime(iso, nowIso, timeZone, t) {
  const at = zoned(Date.parse(iso), timeZone);
  const time = `${pad(at.h)}:${pad(at.mi)}`;
  const near = nearTime(iso, nowIso, timeZone, t);
  return near === t("tasks.near.today", { time }) ? time : near;
}

// ---------------------------------------------------------------------------------------------
// What it does, and where.

/**
 * The new-session page's target for a task's folder; once that is gone, only its device (`repo` "").
 * @param {Snapshot} snap @param {TaskFolder} folder @returns {Target}
 */
export function targetOf(snap, { machine, project, worktree_id }) {
  const own = snap.projects?.find((p) => p.machine === machine && (p.id ?? p.name) === project);
  if (!own) return { machine, repo: "", branch: "" };
  if (worktree_id === undefined) return mainTarget(snap, own);
  // Only unnumbered sample checkouts made during a preview go by their path.
  const tree = snap.worktrees.find((w) => inProject(own, w) && (w.id ?? w.path) === worktree_id);
  return tree ? checkoutTarget(own, tree.branch) : { machine, repo: "", branch: "" };
}

/** A target picked, as the task keeps it. @param {Snapshot} snap @param {Target} target @returns {TaskFolder} */
export function folderAt(snap, target) {
  const { machine } = target;
  const project = projectOf(snap, target);
  if (!project) return { machine, project: "" };
  const tree = snap.worktrees.find((w) => inProject(project, w) && w.branch === target.branch);
  return { machine, project: project.id ?? project.name, ...(project.git && tree ? { worktree_id: tree.id ?? tree.path } : {}) };
}

/** Where a task works, in a line: 「Mac mini / harbor」, with the branch of a checkout that is not the main one.
 * @param {Snapshot} snap @param {NewAction} action */
export function placeText(snap, action) {
  const target = targetOf(snap, action);
  if (!target.repo) return undefined;
  const branch = !action.own && target.branch && !isMain(snap, target) ? ` · ${target.branch}` : "";
  return `${snap.machines.find((m) => m.id === action.machine)?.name ?? ""} / ${target.repo}${branch}`;
}

// ---------------------------------------------------------------------------------------------
// The preview's own hub. Each returns a new list; bad input returns it unchanged.

/** A copy right after the original, paused so it does not run twice by surprise.
 * @param {Task[]} tasks @param {string} id @param {string} newId @returns {Task[]} */
export function duplicateTask(tasks, id, newId) {
  return tasks.flatMap((x) => (x.id === id ? [x, { ...structuredClone(x), id: newId, paused: true, runs: [], queued: 0, failed: false }] : [x]));
}

/** A new task goes to the end of the list; an edited one stays in place. @param {Task[]} tasks @param {Task} task @returns {Task[]} */
export function saveTask(tasks, task) {
  return tasks.some((x) => x.id === task.id) ? tasks.map((x) => (x.id === task.id ? task : x)) : [...tasks, task];
}

/** @param {Task} task @param {Run} run @returns {Task} */
const withRun = (task, run) => ({ ...task, runs: [run, ...task.runs], queued: task.queued + (run.state === "queued" ? 1 : 0) });

/**
 * 「立即运行」 in the preview: over the limit the run queues, on a device out of reach it fails, else it starts.
 * @param {Snapshot} snap @param {Task[]} tasks @param {string} id @param {string} runId
 * @returns {{ snap: Snapshot, tasks: Task[] }}
 */
export function runTask(snap, tasks, id, runId) {
  const task = tasks.find((x) => x.id === id);
  if (!task) return { snap, tasks };
  /** @param {Partial<Run>} run @param {Snapshot} [next] */
  const ran = (run, next = snap) => ({ snap: next, tasks: tasks.map((x) => (x.id === id ? withRun(x, { id: runId, at: snap.now, state: "failed", by: "manual", ...run }) : x)) });
  const { action } = task;
  if (task.runs.filter((r) => r.state === "running").length >= task.parallel) return ran({ state: "queued", ...(action.kind === "send" && { session: action.session }) });
  if (action.kind === "send") {
    const target = snap.sessions.find((x) => x.id === action.session);
    if (!target) return ran({ reason: "session_closed" });
    if (connectionOf(snap, target.machine) !== "online") return ran({ reason: "host_unreachable" });
    return ran({ state: "running", session: target.id }, setPhase(snap, target.id, "running"));
  }
  if (connectionOf(snap, action.machine) !== "online") return ran({ reason: "host_unreachable" });
  const going = task.same ? task.runs.find((r) => snap.sessions.some((x) => x.id === r.session)) : undefined;
  if (going?.session) return ran({ state: "running", session: going.session }, setPhase(snap, going.session, "running"));
  const started = startSession(snap, task, action);
  return started ? ran({ state: "running", session: started.session }, started.snap) : ran({ reason: "workspace_gone" });
}

/** @param {Snapshot} snap @param {Task} task @param {NewAction} action */
function startSession(snap, task, action) {
  const target = targetOf(snap, action);
  const project = projectOf(snap, target);
  if (!project) return null;
  const taken = new Set([...snap.sessions, ...snap.archived].map((x) => x.id));
  let n = taken.size + 1;
  while (taken.has(`n${n}`)) n += 1;
  const session = `n${n}`;
  const branch = action.own ? `cove/${task.id}-${n}` : target.branch;
  if (action.own && !project.git) return null;
  const from = action.own ? withWorktree(snap, freshTarget(snap, project, { mode: "new", name: branch.replaceAll("/", "-"), branch, base: target.branch })) : snap;
  const next = createSession(from, { ...checkoutTarget(project, branch), id: session, agent: action.agent, title: task.name, task: task.id });
  return { snap: next, session };
}

/** A queued run taken out of the queue. @param {Task[]} tasks @param {string} run @returns {Task[]} */
export function cancelRun(tasks, run) {
  return tasks.map((x) =>
    x.runs.some((r) => r.id === run && r.state === "queued") ? { ...x, queued: x.queued - 1, runs: x.runs.map((r) => (r.id === run ? { ...r, state: "skipped", reason: "cancelled" } : r)) } : x,
  );
}
