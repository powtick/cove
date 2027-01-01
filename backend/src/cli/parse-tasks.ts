// `cove task` subcommands.
import { CliTaskCreateParamsSchema, CliTaskUpdateParamsSchema, TASK_CREATE_USAGE, TASK_EDIT_USAGE } from "../ops/cli-task.js";
import { type Rule, resolveAgentAlias, TERMINAL_AGENT } from "../ops/index.js";
import { type CliAction, errorAction, type ParseCliOptions } from "./actions.js";
import { type CliGlobalMeta, type ParsedFlags, parseFlags, parsePositiveInt } from "./flags.js";
import { buildCreatePlace, buildLaunchConfig } from "./parse-sessions.js";
import { parsePagedList, validatedCall, validatedOpCall } from "./validate.js";

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** One flag per kind of rule; its value is checked again by the operation's schema. */
const RULES: Readonly<Record<string, (value: string) => Rule | undefined>> = {
  "--daily": (time) => ({ kind: "daily", time }),
  "--weekdays": (time) => ({ kind: "weekdays", time }),
  "--weekly": (value) => {
    const [names = "", time = ""] = value.split("@");
    const days = names.split(",").map((name) => WEEKDAYS.indexOf(name.trim().slice(0, 3).toLowerCase()));
    return days.includes(-1) ? undefined : { kind: "weekly", days, time };
  },
  "--every": (value) => {
    const match = /^([1-9]\d*)(m|h)$/.exec(value);
    return match ? { kind: "every", minutes: Number(match[1]) * (match[2] === "h" ? 60 : 1) } : undefined;
  },
  "--once": (at) => ({ kind: "once", at }),
  "--cron": (expr) => ({ kind: "cron", expr }),
};
const TASK_VALUES = [
  ...Object.keys(RULES),
  "--event",
  "--account",
  "--source",
  "--topic",
  "--tz",
  "--name",
  "--session",
  "--on",
  "--agent",
  "--cwd",
  "--worktree",
  "--mode",
  "--effort",
  "--model",
  "--service",
  "--max-running",
  "--when-full",
  "--close-session",
  "--same-session",
  "--report",
  "--request-id",
  "--version",
] as const;
const WHAT = ["--session", "--on", "--agent", "--cwd", "--worktree", "--mode", "--effort", "--model", "--service"] as const;

function triggersOf(f: ParsedFlags, opts: ParseCliOptions, create: boolean): Parsed<object[] | undefined> {
  const values = f.values;
  const event = values["--event"];
  if (event !== undefined) {
    if (f.bools.has("--terminal") || resolveAgentAlias(values["--agent"] ?? "") === TERMINAL_AGENT)
      return { ok: false, message: "--event requires a messaging agent. Remove --terminal or use --daily." };
    if (values["--tz"] !== undefined || Object.keys(RULES).some((k) => values[k] !== undefined)) return { ok: false, message: "Choose either --event or a time, without --tz for events." };
    const [plugin, names, extra] = event.split(":");
    const types = names?.split(",");
    if (!plugin || !types?.every(Boolean) || extra !== undefined || f.repeated["--event"]?.length !== 1)
      return { ok: false, message: "Use one --event plugin:type[,type] from cove plugin list <plugin>." };
    const sources = f.repeated["--source"]?.map((id) => ({ id, name: id }));
    return { ok: true, value: [{ kind: "event", plugin, ...(values["--account"] && { account: values["--account"] }), types: [...new Set(types)], ...(sources && { sources }) }] };
  }
  if (values["--account"] !== undefined) return { ok: false, message: "Specify --event with --account." };
  if (values["--source"] !== undefined && (create || Object.keys(RULES).some((flag) => values[flag] !== undefined))) return { ok: false, message: "Specify --event plugin:type with --source." };
  return timedTrigger(values, opts);
}

function timedTrigger(values: ParsedFlags["values"], opts: ParseCliOptions): Parsed<object[] | undefined> {
  const [flag, ...others] = Object.keys(RULES).filter((name) => values[name] !== undefined);
  if (flag === undefined) return values["--tz"] === undefined ? { ok: true, value: undefined } : { ok: false, message: "--tz needs a time such as --daily" };
  if (others.length > 0) return { ok: false, message: `a task has one time: ${[flag, ...others].join(" and ")}` };
  const rule = RULES[flag]?.(values[flag] ?? "");
  if (!rule) return { ok: false, message: `flag ${flag} has a value it cannot use: ${values[flag]}` };
  return { ok: true, value: [{ kind: "schedule", rule, timezone: values["--tz"] ?? opts.timezone?.() ?? "UTC" }] };
}

function actionOf(f: ParsedFlags, opts: ParseCliOptions, allowEmpty: boolean): Parsed<object | undefined> {
  const prompt = f.positionals.join(" ").trim();
  const { "--session": session, "--on": device, "--agent": agent, "--service": service } = f.values;
  const terminal = f.bools.has("--terminal");
  const topic = f.values["--topic"];
  const given = WHAT.some((flag) => f.values[flag] !== undefined) || terminal || f.bools.has("--new-worktree");
  if (topic !== undefined && given) return { ok: false, message: "Choose --topic alone as the target." };
  if (topic !== undefined && (prompt || allowEmpty)) return { ok: true, value: { kind: "send", session: topic, topic, prompt, attachments: [] } };
  if (prompt === "" && !allowEmpty) {
    return given ? { ok: false, message: "say what the task does: a message, or a command with --terminal" } : { ok: true, value: undefined };
  }
  if (session !== undefined) return { ok: true, value: { kind: "send", session, prompt, attachments: [] } };
  if (terminal && agent !== undefined) return { ok: false, message: "--terminal runs a command without an agent" };
  const place = buildCreatePlace(f.values, f.bools.has("--new-worktree"), opts.resolveCwd);
  if (!place.ok) return place;
  return {
    ok: true,
    value: {
      kind: "create",
      ...(device !== undefined && { device }),
      ...(terminal ? { agent: TERMINAL_AGENT, form: "terminal" } : agent !== undefined && { agent: resolveAgentAlias(agent) }),
      place: place.place,
      ...(service !== undefined && { service }),
      config: buildLaunchConfig(f.values) ?? {},
      prompt,
      attachments: [],
    },
  };
}

function onOff(flag: string, value: string | undefined): Parsed<boolean | undefined> {
  if (value === undefined || value === "on" || value === "off") return { ok: true, value: value === undefined ? undefined : value === "on" };
  return { ok: false, message: `flag ${flag} is on or off` };
}

function parseDefinition(args: readonly string[], opts: ParseCliOptions, create = false): Parsed<{ f: ParsedFlags; fields: object }> {
  const f = parseFlags(args, { valueFlags: TASK_VALUES, boolFlags: ["--terminal", "--new-worktree", "--paused"], textPositionals: true });
  if (!f.ok) return f;
  const triggers = triggersOf(f, opts, create);
  const action = actionOf(f, opts, create && !!f.values["--event"]);
  const running = parsePositiveInt("--max-running", f.values["--max-running"]);
  const closes = onOff("--close-session", f.values["--close-session"]);
  const same = onOff("--same-session", f.values["--same-session"]);
  const report = onOff("--report", f.values["--report"]);
  for (const part of [triggers, action, running, closes, same, report]) if (!part.ok) return part;
  const { "--name": name, "--when-full": whenFull } = f.values;
  const fields = {
    ...(name !== undefined && { name }),
    ...(triggers.ok && triggers.value && { triggers: triggers.value }),
    ...(action.ok && action.value && { action: action.value }),
    ...(running.ok && running.value !== undefined && { max_running: running.value }),
    ...(whenFull !== undefined && { when_full: whenFull }),
    ...(closes.ok && closes.value !== undefined && { close_session: closes.value }),
    ...(same.ok && same.value !== undefined && { same_session: same.value }),
    ...(report.ok && report.value !== undefined && { report: report.value }),
  };
  return { ok: true, value: { f, fields } };
}

function parseTaskCreate(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const parsed = parseDefinition(args, opts, true);
  if (!parsed.ok) return errorAction(parsed.message);
  const { f, fields } = parsed.value;
  if (!("name" in fields && "triggers" in fields && "action" in fields) || f.values["--version"] !== undefined) return errorAction(`usage: ${TASK_CREATE_USAGE}`);
  const params = { request_id: f.values["--request-id"] ?? opts.generateRequestId(), ...fields, ...(f.bools.has("--paused") && { paused: true }) };
  return validatedCall("task/create", CliTaskCreateParamsSchema, params, meta);
}

function parseTaskEdit(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [task, ...rest] = args;
  const parsed = parseDefinition(rest, opts);
  if (!parsed.ok) return errorAction(parsed.message);
  const { f, fields } = parsed.value;
  const version = parsePositiveInt("--version", f.values["--version"]);
  if (!task || task.startsWith("-") || !version.ok || version.value === undefined || f.bools.has("--paused")) return errorAction(`usage: ${TASK_EDIT_USAGE}`);
  return validatedCall(
    "task/update",
    CliTaskUpdateParamsSchema,
    {
      task,
      request_id: f.values["--request-id"] ?? opts.generateRequestId(),
      explicit_change: true,
      ...(f.values["--event"] && { account_selection: true }),
      changes: fields,
      ...(f.repeated["--source"] && !f.values["--event"] && { sources: f.repeated["--source"] }),
      version: version.value,
      ...(f.values["--topic"] && !("action" in fields) && { topic: f.values["--topic"] }),
    },
    meta,
  );
}

/** `pause` and `resume`: one task, or all of them by the domain's own switch. */
function parseTaskPause(sub: "pause" | "resume", args: readonly string[], meta: CliGlobalMeta): CliAction {
  const f = parseFlags(args, { boolFlags: ["--all"] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length !== (f.bools.has("--all") ? 0 : 1)) return errorAction(`usage: cove task ${sub} (<task> | --all)`);
  if (f.bools.has("--all")) return { kind: "pause_all", paused: sub === "pause", meta };
  return validatedOpCall(`task/${sub}`, { task: f.positionals[0] }, meta);
}

function parseTaskRun(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--request-id", "--event"] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length !== 1) return errorAction("usage: cove task run <task> [--event id] [--request-id <id>]");
  return validatedOpCall("task/run", { request_id: f.values["--request-id"] ?? opts.generateRequestId(), task: f.positionals[0], ...(f.values["--event"] && { event: f.values["--event"] }) }, meta);
}

const ONE: Readonly<Record<string, { readonly op: string; readonly field: "task" | "run" }>> = {
  get: { op: "task/get", field: "task" },
  rm: { op: "task/delete", field: "task" },
  remove: { op: "task/delete", field: "task" },
  cancel: { op: "task/cancel_run", field: "run" },
};

export function parseTask(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub = "", ...rest] = args;
  switch (sub) {
    case "ls":
    case "list":
      return parsePagedList("task/list", rest, meta);
    case "create":
      return parseTaskCreate(rest, meta, opts);
    case "edit":
      return parseTaskEdit(rest, meta, opts);
    case "pause":
    case "resume":
      return parseTaskPause(sub, rest, meta);
    case "run":
      return parseTaskRun(rest, meta, opts);
    case "runs": {
      const [task, ...page] = rest;
      if (!task || task.startsWith("-")) return errorAction("usage: cove task runs <task> [--limit <n>] [--after <cursor>]");
      return parsePagedList("task/runs", page, meta, [], { task });
    }
  }
  const one = ONE[sub];
  if (!one) return errorAction("usage: cove task <ls|get|create|edit|pause|resume|run|runs|cancel|rm> ...");
  if (rest.length !== 1) return errorAction(`usage: cove task ${sub} <${one.field}>`);
  return validatedOpCall(one.op, { [one.field]: rest[0] }, meta);
}
