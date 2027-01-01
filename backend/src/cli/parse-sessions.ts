// Session subcommands.

import { isJsonObject } from "@agent-bridge/protocol";
import { prettifyError } from "zod";

import { CliAnswerParamsSchema, parseCardRef } from "../ops/cli-answer.js";
import { RENAME_USAGE, RESUME_USAGE } from "../ops/cli-commands.js";
import { CliCreateParamsSchema } from "../ops/cli-create.js";
import { sessionOfLetter } from "../ops/cli-session.js";
import { resolveAgentAlias, TERMINAL_AGENT } from "../ops/index.js";
import { SessionTitleSchema } from "../ops/session.js";
import { CLI_WAIT_DEFAULT_TIMEOUT_S } from "../shared/constants.js";
import type { CliAction, CliWaitPlan, ParseCliOptions } from "./actions.js";
import { errorAction } from "./actions.js";
import { type CliGlobalMeta, type ParsedFlags, parseFlags, parsePositiveInt } from "./flags.js";
import { BRANCH_FLAGS, branchOf, cliDirectory } from "./parse-worktrees.js";
import { validatedAbpCall, validatedCall, validatedOpCall } from "./validate.js";

const WAIT_PLAN: CliWaitPlan = { timeoutSeconds: CLI_WAIT_DEFAULT_TIMEOUT_S };

/** Where `cove create` starts: the directory, a worktree of its repository by name, or a new worktree there. */
export function buildCreatePlace(
  values: Readonly<Record<string, string>>,
  fresh: boolean,
  resolveCwd: ParseCliOptions["resolveCwd"],
): { ok: true; place: Record<string, unknown> } | { ok: false; message: string } {
  const { "--cwd": cwd, "--worktree": worktree } = values;
  const here = cliDirectory(cwd, resolveCwd);
  if (!fresh) {
    if (BRANCH_FLAGS.some((flag) => values[flag] !== undefined)) return { ok: false, message: "--branch, --new-branch and --base need --new-worktree" };
    return { ok: true, place: { ...here, ...(worktree === undefined ? {} : { worktree }) } };
  }
  const picked = branchOf(values);
  if (!picked.ok) return picked;
  const made = { ...(worktree === undefined ? {} : { name: worktree }), ...(picked.branch === undefined ? {} : { branch: picked.branch }) };
  return { ok: true, place: { ...here, new_worktree: made } };
}

export function buildLaunchConfig(values: Readonly<Record<string, string>>): Record<string, string> | undefined {
  const cfg: Record<string, string> = {};
  if (values["--mode"] !== undefined) cfg.mode = values["--mode"];
  if (values["--effort"] !== undefined) cfg.effort = values["--effort"];
  if (values["--model"] !== undefined) cfg.model = values["--model"];
  return Object.keys(cfg).length > 0 ? cfg : undefined;
}

function invalidReport(report: string | undefined) {
  return report !== undefined && report !== "on" && report !== "off";
}

export function parseCreate(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, {
    valueFlags: ["--report", "--event", "--on", "--agent", "--name", "--title", "--cwd", "--worktree", ...BRANCH_FLAGS, "--mode", "--effort", "--model", "--service", "--request-id"],
    boolFlags: ["--new-worktree", "--terminal", "--wait"],
    textPositionals: true,
  });
  if (!f.ok) return errorAction(f.message);
  const report = f.values["--report"];
  if (invalidReport(report)) return errorAction("--report requires on or off");
  const device = f.values["--on"];
  const rawAgent = f.values["--agent"];
  const place = buildCreatePlace(f.values, f.bools.has("--new-worktree"), opts.resolveCwd);
  if (!place.ok) return errorAction(place.message);
  const config = buildLaunchConfig(f.values);
  const prompt = f.positionals.length > 0 ? f.positionals.join(" ") : undefined;
  const wait = f.bools.has("--wait");
  if (wait && prompt === undefined && !f.values["--event"]) return errorAction("create --wait needs the task text");
  const requestId = f.values["--request-id"] ?? opts.generateRequestId();
  const params: Record<string, unknown> = {
    request_id: requestId,
    ...(report !== undefined && { report: report === "on" }),
    ...(wait && { report_wait: true }),
    ...(f.values["--name"] === undefined ? {} : { name: f.values["--name"] }),
    ...(f.values["--title"] === undefined ? {} : { title: f.values["--title"] }),
    ...(device === undefined ? {} : { device }),
    ...(rawAgent === undefined ? {} : { agent: resolveAgentAlias(rawAgent) }),
    place: place.place,
    ...(f.bools.has("--terminal") ? { form: "terminal" } : {}),
    ...(f.values["--service"] === undefined ? {} : { service: f.values["--service"] }),
    ...(config === undefined ? {} : { config }),
    ...(prompt === undefined ? {} : { first_input: { input_id: requestId, parts: [{ type: "text", text: prompt }] } }),
  };
  const plain = validatedCall("session/create", CliCreateParamsSchema, params, meta);
  const call = f.repeated["--event"] ? forwardCreate(plain, f.repeated["--event"], meta) : plain;
  if (call.kind !== "call") return call;
  if (!wait) return call;
  return { kind: "create", call: { op: call.op, params: call.params }, wait: WAIT_PLAN, meta };
}

export function parseResume(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--location", "--service", "--mode", "--effort", "--model", "--request-id"], textPositionals: true });
  if (!f.ok) return errorAction(f.message);
  const [session, ...promptParts] = f.positionals;
  if (!session) return errorAction(`usage: ${RESUME_USAGE}`);
  const config = buildLaunchConfig(f.values);
  const rawService = f.values["--service"];
  const service = rawService === "none" ? null : rawService;
  const prompt = promptParts.length > 0 ? promptParts.join(" ") : undefined;
  const requestId = f.values["--request-id"] ?? opts.generateRequestId();
  const params: Record<string, unknown> = {
    request_id: requestId,
    session,
    ...(f.values["--location"] === undefined ? {} : { location: f.values["--location"] }),
    ...(service === undefined ? {} : { service }),
    ...(config === undefined ? {} : { config }),
    ...(prompt === undefined ? {} : { first_input: { input_id: requestId, parts: [{ type: "text", text: prompt }] } }),
  };
  return validatedOpCall("session/resume", params, meta);
}

export function parseSend(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--report", "--cancel", "--file", "--request-id", "--topic", "--event"], boolFlags: ["--now", "--wait"], textPositionals: true });
  if (!f.ok) return errorAction(f.message);
  const topic = f.values["--topic"];
  const refs = f.repeated["--event"];
  const [session, ...textParts] = topic ? ["topic", ...f.positionals] : f.positionals;
  const report = f.values["--report"];
  if (invalidReport(report)) return errorAction("--report requires on or off");
  const cancel = f.values["--cancel"];
  if (cancel !== undefined) return cancelLetter(f, meta, cancel);
  if (!session) return errorAction('usage: cove send <session> "…" [--now] [--wait] [--request-id <id>] | cove send --cancel <incoming-id>');
  const text = textParts.join(" ");
  const files = f.repeated["--file"]?.map((file) => opts.resolveCwd(file));
  if (textParts.length === 0 && !files && !refs) return errorAction("send requires message text or --file");
  // The letter id names its session, so `send --cancel <id>` needs nothing else; `--request-id` makes a retry the same letter.
  const request = f.values["--request-id"] ?? opts.generateRequestId();
  const call = refs ? forwardSend({ session, topic, text, request }, refs, meta) : letter(session, topic, text, request, meta);
  if (call.kind !== "call") return call;
  const now = f.bools.has("--now");
  if (now && refs) return errorAction("Remove --now to queue events for a busy session.");
  const wait = f.bools.has("--wait");
  if (!isJsonObject(call.params)) return errorAction("invalid prompt");
  const params = { ...call.params, ...(report !== undefined && { report: report === "on" }), ...(wait && { report_wait: true }) };
  if (!now && !wait && !files) return { ...call, params };
  return {
    kind: "send",
    call: { op: call.op, params },
    session,
    now,
    ...(files && { files }),
    ...(wait ? { wait: WAIT_PLAN } : {}),
    meta,
  };
}

export function parseRead(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const f = parseFlags(args, { valueFlags: ["--turns"], boolFlags: ["--screen"] });
  if (!f.ok) return errorAction(f.message);
  const [session] = f.positionals;
  if (!session || f.positionals.length > 1) return errorAction("usage: cove read <session> [--turns <n>] [--screen]");
  const turns = parsePositiveInt("--turns", f.values["--turns"]);
  if (!turns.ok) return errorAction(turns.message);
  return validatedOpCall(
    "session/read",
    {
      session,
      ...(turns.value === undefined ? { latest: true } : { turns: turns.value }),
      ...(f.bools.has("--screen") ? { screen: true } : {}),
    },
    meta,
  );
}

export function parseAnswer(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--occurrence", "--text", "--reason", "--request-id"], boolFlags: ["--persist"] });
  if (!f.ok) return errorAction(f.message);
  const [session, raw, ...choices] = f.positionals;
  const card = raw && parseCardRef(raw, f.values["--occurrence"]);
  if (!session || !card) return errorAction("answer requires a session and an interaction occurrence (<interaction>:<occurrence> or --occurrence <occ>)");
  const texts = f.repeated["--text"];
  return validatedCall(
    "interaction/respond",
    CliAnswerParamsSchema,
    {
      session,
      ...card,
      ...(choices.length > 1 || texts ? { choices, ...(texts && { texts }) } : choices.length ? { option: choices[0] } : {}),
      ...(f.values["--reason"] === undefined ? {} : { reason: f.values["--reason"] }),
      ...(f.bools.has("--persist") ? { allow_persist: true } : {}),
      idempotency_key: f.values["--request-id"] ?? opts.generateRequestId(),
    },
    meta,
  );
}

export function parseRename(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--request-id"], textPositionals: true });
  if (!f.ok) return errorAction(f.message);
  const [session, ...parts] = f.positionals;
  if (!session || !parts.length) return errorAction(`usage: ${RENAME_USAGE}`);
  const method = "session/set_meta";
  const title = SessionTitleSchema.safeParse(parts.join(" "));
  if (!title.success) return errorAction(`${method}: ${prettifyError(title.error)}`);
  return validatedAbpCall(method, { session, title: title.data, idempotency_key: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
}

export function parseInterrupt(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--request-id"] });
  if (!f.ok) return errorAction(f.message);
  const [session] = f.positionals;
  if (!session || f.positionals.length !== 1) return errorAction("usage: cove interrupt <session>");
  return validatedAbpCall("session/interrupt", { session, idempotency_key: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
}

export function parseClose(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--request-id"], boolFlags: ["--detach"] });
  if (!f.ok) return errorAction(f.message);
  const [first, ...rest] = f.positionals;
  if (first === undefined) return errorAction("usage: cove close <session>... [--detach]");
  const requestId = f.values["--request-id"];
  if (requestId !== undefined && rest.length > 0) return errorAction("--request-id is for closing one session");
  const mode = f.bools.has("--detach") ? "detach" : "terminate";
  // ABP keeps one idempotency key per request; each session gets its own unless the caller pinned one.
  const calls = [first, ...rest].map((session) => ({
    op: "session/close",
    session,
    params: { session, mode, idempotency_key: requestId ?? opts.generateRequestId() },
  }));
  return { kind: "close", calls, meta };
}

export function parseWait(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const f = parseFlags(args, { valueFlags: ["--timeout"], boolFlags: ["--any"] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length === 0) return errorAction("usage: cove wait <session>... [--any] [--timeout <seconds>]");
  const timeout = parsePositiveInt("--timeout", f.values["--timeout"]);
  if (!timeout.ok) return errorAction(timeout.message);
  return {
    kind: "wait",
    sessions: [...f.positionals],
    any: f.bools.has("--any"),
    timeoutSeconds: timeout.value ?? CLI_WAIT_DEFAULT_TIMEOUT_S,
    meta,
  };
}

export function parseAgent([sub, ...args]: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--request-id"], textPositionals: true });
  if (!f.ok) return errorAction(f.message);
  const [session, agent, ...message] = f.positionals;
  if (sub !== "send" || !session || !agent || !message.length) return errorAction("usage: cove agent send <session> <agent-id> <message>");
  return validatedAbpCall("session/agent_message", { session, agent, text: message.join(" "), idempotency_key: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
}

export function parseBackground([sub, ...args]: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  if (sub === "stop") return parseBackgroundStop(args, meta, opts);
  if (sub !== "output" && sub !== "events") return errorAction("usage: cove bg <stop|output|events> ...");
  const f = parseFlags(args, { valueFlags: ["--limit", "--after"] });
  if (!f.ok) return errorAction(f.message);
  const [session, task] = f.positionals;
  if (!session || !task || f.positionals.length !== 2) return errorAction(`usage: cove bg ${sub} <session> <task-id> [--limit N] [--after cursor]`);
  const limit = parsePositiveInt("--limit", f.values["--limit"]);
  if (!limit.ok) return errorAction(limit.message);
  const after = f.values["--after"];
  return validatedOpCall(
    sub === "output" ? "session/task_output" : "session/monitor_events",
    { session, task, ...(limit.value !== undefined && { limit: limit.value }), ...(after !== undefined && { after }) },
    meta,
  );
}

function parseBackgroundStop(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--request-id"], boolFlags: ["--all"] });
  if (!f.ok) return errorAction(f.message);
  const [session, task] = f.positionals;
  const all = f.bools.has("--all");
  if (!session || f.positionals.length !== (all ? 1 : 2)) return errorAction("usage: cove bg stop <session> (<task-id>|--all)");
  return validatedAbpCall("session/background_stop", { session, ...(all ? { all } : { task }), idempotency_key: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
}

function eventRefs(values: string[]) {
  const events: { plugin: string; id: string }[] = [];
  for (const ref of values) {
    const split = ref.indexOf(":");
    if (split < 1 || split === ref.length - 1) return undefined;
    events.push({ plugin: ref.slice(0, split), id: ref.slice(split + 1) });
  }
  return events;
}

function forwardCreate(plain: CliAction, refs: string[], meta: CliGlobalMeta): CliAction {
  if (plain.kind !== "call" || !isJsonObject(plain.params)) return plain;
  const { request_id, first_input, form, report, report_wait, ...target } = plain.params;
  if (form || target.agent === TERMINAL_AGENT) return errorAction("Use --event with a messaging agent. Remove --terminal.");
  const events = eventRefs(refs);
  if (!events) return errorAction("Use --event plugin:id from cove plugin events.");
  const parts = isJsonObject(first_input) && first_input.parts;
  const text = Array.isArray(parts) && isJsonObject(parts[0]) ? parts[0].text : "";
  if (typeof request_id !== "string" || typeof text !== "string") return errorAction("Supply a request ID and message text.");
  return {
    kind: "call",
    op: "plugin/forward",
    params: { request_id, events, text, ...(report !== undefined && { report }), ...(report_wait !== undefined && { report_wait }), target: { ...target, kind: "new_session" } },
    meta,
  };
}

function forwardSend({ session, topic, text, request }: { session: string; topic: string | undefined; text: string; request: string }, refs: string[], meta: CliGlobalMeta) {
  const events = eventRefs(refs);
  if (!events) return errorAction("Use --event plugin:id from cove plugin events.");
  const target = topic ? { kind: "topic", topic } : { kind: "session", session };
  return validatedOpCall("plugin/forward", { request_id: request, events, text, target }, meta);
}

function letter(session: string, topic: string | undefined, text: string, request: string, meta: CliGlobalMeta): CliAction {
  const call = validatedAbpCall("session/prompt", { session, input_id: session + ":" + request, parts: [{ type: "text", text }] }, meta);
  if (topic && call.kind === "call" && isJsonObject(call.params)) return { ...call, params: { ...call.params, topic } };
  return call;
}

function cancelLetter(f: ParsedFlags, meta: CliGlobalMeta, cancel: string) {
  if (f.positionals.length || f.bools.size || Object.keys(f.values).length > 1) return errorAction("usage: cove send --cancel <incoming-id>");
  const target = sessionOfLetter(cancel);
  if (!target) return errorAction("send --cancel needs the incoming id printed by cove send");
  return validatedAbpCall("input/cancel", { session: target, input_id: cancel }, meta);
}
