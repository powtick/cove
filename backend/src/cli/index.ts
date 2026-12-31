// Thin CLI entrypoint: parses argv, forwards over `~/.cove/node/cli.sock`, formats output, returns exit code.
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

import { sessionOfLetter } from "../ops/cli-session.js";
import { OPS } from "../ops/index.js";
import { type Clock, type Scheduler, systemClock, systemScheduler } from "../platform/clock.js";
import { createBunCommandRunner } from "../platform/process.js";
import type { UnixSocketTransport } from "../platform/socket.js";
import { SECOND_MS } from "../shared/constants.js";
import { cliSocketPath } from "../shared/node-socket.js";
import type { CliAction, CliCloseStep } from "./actions.js";
import { renderHelpText, renderSkillDoc } from "./catalog.js";
import { CliSocketClient } from "./client.js";
import { streamEvents } from "./events.js";
import {
  type CliCloseItem,
  type CliError,
  type CliWaitItem,
  cliExitCodeOf,
  formatCliError,
  formatCliSuccess,
  formatCloseItems,
  formatCreateWait,
  formatSendWait,
  formatWaitItems,
  type OutputMode,
  pendingCards,
  replyOfNewestTurn,
} from "./output.js";
import { parseCliArgs } from "./parse.js";
import { installPlugin, newPlugin } from "./plugins.js";
import { explainReceipt } from "./receipt.js";
import { callWithFiles } from "./tool-files.js";
import { type CliCaller, type WaitOutcome, waitForLetter, waitForSessions } from "./wait.js";

export interface ThinCliEnv {
  readonly executable?: string;
  readonly cwd?: string;
  readonly nodeDir: string;
  readonly sessionId?: string;
  readonly isTTY: boolean;
  /** What git runs with. */
  readonly inheritedEnv?: Readonly<Record<string, string>>;
}

export interface ThinCliDeps {
  readonly signal?: AbortSignal;
  readonly transport?: UnixSocketTransport;
  readonly scheduler?: Scheduler;
  readonly clock?: Clock;
  readonly generateRequestId?: () => string;
  readonly readStdin?: () => Promise<string>;
  readonly writeOut?: (text: string) => void;
  readonly writeErr?: (text: string) => void;
}

function notFound(session: string): { readonly name: "not_found"; readonly retryable: false; readonly message: string } {
  return { name: "not_found", retryable: false, message: `session ${session} not found` };
}

function internal(message: string): { readonly name: "internal"; readonly retryable: false; readonly message: string } {
  return { name: "internal", retryable: false, message };
}

type Receipt = { received: string; phase?: string | undefined };

/** Read only the turn that just settled. A tool-only turn has no reply to print. */
async function lastTurnReply(call: CliCaller, item: CliWaitItem, receipts: Map<string, Receipt>) {
  const { session } = item;
  const reply = await call.call("session/read", { session, turns: 1 });
  if (!reply.ok) return;
  const data = OPS["session/read"].result.safeParse(reply.result).data;
  const turn = data?.turns.at(-1);
  const phase = item.state === "waiting" ? data?.waiting_phase : undefined;
  if (turn && call.reports && (item.state !== "waiting" || phase)) receipts.set(session, { received: turn.id, phase });
  return replyOfNewestTurn(reply.result);
}

async function withReply(call: CliCaller, item: CliWaitItem, receipts: Map<string, Receipt>): Promise<CliWaitItem> {
  if (!item.settled) return item;
  const reply = await lastTurnReply(call, item, receipts);
  const snapshot = item.pending_interactions > 0 ? await call.call("session/get", { session: item.session }) : undefined;
  return { ...item, ...(reply !== undefined && { reply }), ...(snapshot?.ok && { interactions: pendingCards(snapshot.result) }) };
}

/** The CLI's directory (`cwd`) with links resolved. An explicit --on may name this node; the hub knows which device it resolves to. */
async function physicalDirectory(params: JsonValue): Promise<JsonValue> {
  if (!isJsonObject(params)) return params;
  // What a scheduled task does says where, like a session.
  if (isJsonObject(params.target)) return { ...params, target: await physicalDirectory(params.target) };
  if (isJsonObject(params.changes)) return { ...params, changes: await physicalDirectory(params.changes) };
  if (isJsonObject(params.action)) return { ...params, action: await physicalDirectory(params.action) };
  const at = async (here: JsonObject): Promise<JsonObject> => {
    if (typeof here.cwd !== "string") return here;
    const cwd = here.cwd;
    // A remote path need not exist on this machine. The target node handles inaccessible or missing paths.
    const physical = await realpath(cwd).catch(() => cwd);
    if (physical === cwd) return here;
    return { ...here, ...(params.device === undefined ? { cwd: physical } : { local_cwd: physical }) };
  };
  return isJsonObject(params.place) ? { ...params, place: await at(params.place) } : at(params);
}

async function providerInput(action: CliAction, readStdin: ThinCliDeps["readStdin"]): Promise<boolean> {
  if (action.kind === "call" && (action.op === "provider/create" || action.op === "provider/update") && isJsonObject(action.params)) {
    const params = action.params;
    if (params.config_text === "-" || params.api_key === "-") {
      try {
        const input = await (
          readStdin ??
          (async () => {
            const chunks: Buffer[] = [];
            for await (const bytes of process.stdin) chunks.push(Buffer.from(bytes));
            return Buffer.concat(chunks).toString("utf8");
          })
        )();
        if (params.config_text === "-") params.config_text = input;
        else params.api_key = input.trimEnd();
      } catch {
        return false;
      }
    }
  }
  return true;
}

export async function runThinCli(argv: readonly string[], env: ThinCliEnv, deps: ThinCliDeps = {}): Promise<number> {
  const writeOut = deps.writeOut ?? ((text: string) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text: string) => process.stderr.write(text));
  const generateRequestId = deps.generateRequestId ?? randomUUID;
  const scheduler = deps.scheduler ?? systemScheduler;
  const clock = deps.clock ?? systemClock;
  const action = parseCliArgs(argv, {
    sessionId: env.sessionId,
    generateRequestId,
    resolveCwd: (path = ".") => resolve(env.cwd ?? process.cwd(), path),
    timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  if (action.kind === "help") {
    writeOut(action.command ?? renderHelpText(env.executable));
    return 0;
  }
  if (action.kind === "skill") {
    writeOut(renderSkillDoc(env.executable));
    return 0;
  }
  if (action.kind === "error") {
    const mode = { json: argv.includes("--json"), isTTY: env.isTTY };
    writeErr(formatCliError({ name: "invalid_params", retryable: false, message: action.message }, mode));
    return action.exitCode;
  }

  if (!(await providerInput(action, deps.readStdin))) {
    writeErr(formatCliError({ name: "invalid_params", message: "Could not read provider input", retryable: false }, { json: action.meta.json, isTTY: env.isTTY }));
    return 2;
  }
  const nodeDir = action.meta.nodeDir ?? env.nodeDir;
  const client = new CliSocketClient({
    socketPath: cliSocketPath(nodeDir),
    ...(deps.transport === undefined ? {} : { transport: deps.transport }),
    scheduler,
  });
  const mode: OutputMode = { json: action.meta.json, isTTY: env.isTTY };
  const call: CliCaller = {
    reports: env.sessionId !== undefined,
    call: async (op, params, files) =>
      client.call({
        op,
        ...(files && { files: env.sessionId ? files : files.map((path) => resolve(env.cwd ?? process.cwd(), path)) }),
        params: await physicalDirectory(params),
        ...(env.sessionId === undefined ? {} : { sessionId: env.sessionId }),
      }),
  };
  const fail = (error: Parameters<typeof formatCliError>[0]): number => {
    writeErr(formatCliError(error, mode));
    return cliExitCodeOf(error);
  };
  const now = () => clock.now();

  if (action.kind === "events") return streamEvents(action.sessions, { call, writeOut, scheduler, signal: deps.signal, fail });
  return runAction(action, { call, mode, writeOut, scheduler, now, fail, env: env.inheritedEnv ?? {} });
}

interface RunContext {
  readonly call: CliCaller;
  readonly mode: OutputMode;
  readonly writeOut: (text: string) => void;
  readonly scheduler: Scheduler;
  readonly now: () => number;
  readonly fail: (error: Parameters<typeof formatCliError>[0]) => number;
  readonly env: Readonly<Record<string, string>>;
}

/** Fails the command when the wait could not report a settled turn; `undefined` when it did. */
function waitStopped(outcome: WaitOutcome, context: RunContext): number | undefined {
  if (outcome.error !== undefined) return context.fail({ ...outcome.error, message: outcome.error.message ?? "session list failed" });
  if (outcome.missing.length > 0) return context.fail(notFound(outcome.missing[0] ?? "?"));
  return undefined;
}

async function runAction(action: Exclude<CliAction, { kind: "events" }>, context: RunContext): Promise<number> {
  switch (action.kind) {
    case "call":
      return runCall(action.op, action.params, context);
    case "topic_repo":
      return editTopic(action, context);
    case "send":
      return runSend(action, context);
    case "create":
      return runCreate(action, context);
    case "close":
      return runClose(action.calls, context);
    case "wait":
      return runWait(action.sessions, action.any, action.timeoutSeconds, context);
    case "plugin_new":
      return finishPlugin("plugin/new", await newPlugin(action), context);
    case "plugin_install":
      return finishPlugin("plugin/install", await installPlugin(action, context.call, { runner: createBunCommandRunner(), env: context.env }), context);
    case "pause_all":
      return runPauseAll(action.paused, context);
    case "help":
    case "skill":
      return 0;
    case "error":
      return action.exitCode;
  }
}

async function editTopic(a: Extract<CliAction, { kind: "topic_repo" }>, context: RunContext): Promise<number> {
  const read = await context.call.call("topic/get", a.topic ? { topic: a.topic } : {});
  if (!read.ok) return context.fail(read.error);
  const got = OPS["topic/get"].result.safeParse(read.result);
  if (!got.success) return context.fail(internal("Malformed topic"));
  const { id, version, repos = [] } = got.data.topic;
  const entries = repos.map(({ device, workspace, note = "" }) => ({ device, workspace, note }));
  if (a.add) {
    const failed = await importProject(a, context, entries);
    if (failed !== undefined) return failed;
  } else {
    const matches = repos.filter((r) => [r.workspace, r.path, r.name].includes(a.ref));
    if (!matches[0] || matches.length !== 1) return context.fail({ name: matches.length ? "conflict" : "not_found", retryable: false, message: "Specify one repository by workspace ID." });
    entries.splice(repos.indexOf(matches[0]), 1);
  }
  return runCall("topic/repos", { topic: id, version, repos: entries }, context);
}

async function runCall(op: string, params: JsonValue, context: RunContext): Promise<number> {
  const response = op === "plugin/call_tool" && isJsonObject(params) ? await callWithFiles(context.call.call, params) : await context.call.call(op, params);
  if (!response.ok) return context.fail(response.error);
  context.writeOut(formatCliSuccess(op, op === "session/prompt" ? await explainReceipt(context.call, response.result) : response.result, context.mode, params));
  return 0;
}

function finishPlugin(op: string, done: Awaited<ReturnType<typeof newPlugin>>, context: RunContext): number {
  if (!done.ok) return context.fail(done.error);
  context.writeOut(formatCliSuccess(op, done.result, context.mode));
  return 0;
}

/** The switch is a domain setting: read its version, then write it. */
async function runPauseAll(paused: boolean, context: RunContext): Promise<number> {
  const read = await context.call.call("domain/get", {});
  if (!read.ok) return context.fail(read.error);
  const domain = OPS["domain/get"].result.safeParse(read.result);
  if (!domain.success) return context.fail(internal("malformed domain/get result from the local node"));
  const { automations } = domain.data.domain.settings;
  if (!automations) return context.fail({ name: "module_disabled", retryable: false });
  return runCall("domain/update_settings", { key: "automations", value: { paused }, version: automations.version }, context);
}

function letterReceipt(call: CliCaller, receipt: JsonObject, result: { timedOut: boolean; waiting_phase?: string | undefined; delivery?: { turn?: string | undefined; state: string } | undefined }) {
  const { delivery, waiting_phase: phase } = result;
  if (result.timedOut || !call.reports || receipt.report !== true || !delivery) return;
  if (delivery.turn === "running") return phase;
  if (delivery.turn || delivery.state === "failed" || delivery.state === "cancelled") return "final";
}

function letterSession(receipt: JsonObject, input: string, fallback: string) {
  return typeof receipt.session === "string" ? receipt.session : (sessionOfLetter(input) ?? fallback);
}

async function runSend(action: Extract<CliAction, { kind: "send" }>, context: RunContext): Promise<number> {
  const original = action.call.params;
  const params = action.now && isJsonObject(original) ? { ...original, when_busy: "steer" } : original;
  const response = await context.call.call(action.call.op, params, action.files);
  if (!response.ok) return context.fail(response.error);
  const receipt = await explainReceipt(context.call, response.result);
  if (action.wait === undefined) {
    context.writeOut(formatCliSuccess("session/prompt", receipt, context.mode));
    return 0;
  }
  if (!isJsonObject(receipt) || typeof receipt.input_id !== "string") return context.fail(internal("missing letter ID"));
  const session = letterSession(receipt, receipt.input_id, action.session);
  const result = await waitForLetter({ call: context.call, scheduler: context.scheduler, now: context.now, timeoutMs: action.wait.timeoutSeconds * SECOND_MS }, session, receipt.input_id);
  if (!result.ok) return context.fail(result.error);
  const { delivery, reply, timedOut } = result;
  const state = delivery?.state ?? String(receipt.state);
  const updated: JsonObject = { ...receipt, state, ...(delivery?.returned && { returned: true }) };
  if (state !== "queued") delete updated.queue_reason;
  const item = {
    session,
    state: result.wait_state ?? (delivery?.returned ? "returned" : state),
    ...(delivery?.turn && { turn: delivery.turn }),
    pending_inputs: delivery?.pending_inputs ?? 0,
    pending_interactions: delivery?.pending_interactions ?? 0,
    settled: !timedOut,
    ...(reply && { reply }),
  };
  const received = letterReceipt(context.call, receipt, result);
  if (received === "final") updated.report = false;
  context.writeOut(formatSendWait(updated, item, timedOut, context.mode));
  if (received) await context.call.call("session/report_wait", { session, input_id: receipt.input_id, received: receipt.input_id, ...(received !== "final" && { phase: received }) });
  return 0;
}

async function runCreate(action: Extract<CliAction, { kind: "create" }>, context: RunContext): Promise<number> {
  const response = await context.call.call(action.call.op, action.call.params);
  if (!response.ok) return context.fail(response.error);
  const parsed = OPS["session/create"].result.safeParse(response.result);
  const forwarded = action.call.op === "plugin/forward" && isJsonObject(response.result) ? response.result.session : undefined;
  const session = parsed.success ? parsed.data.session.id : forwarded;
  if (typeof session !== "string") return context.fail(internal("malformed create result from the local node"));
  const outcome = await waitForSessions({
    targets: [{ session, needsTurn: true }],
    any: true,
    timeoutMs: action.wait.timeoutSeconds * SECOND_MS,
    call: context.call,
    scheduler: context.scheduler,
    now: context.now,
  });
  const stopped = waitStopped(outcome, context);
  if (stopped !== undefined) return stopped;
  const item = outcome.items[0];
  if (item === undefined) return context.fail(internal("the session list did not report the new session"));
  const receipts = new Map<string, Receipt>();
  const read = await withReply(context.call, item, receipts);
  const result = receipts.size && item.state !== "waiting" && isJsonObject(response.result) && response.result.report === true ? { ...response.result, report: false } : response.result;
  context.writeOut(formatCreateWait(result, read, outcome.timed_out, context.mode));
  await acknowledge(context.call, receipts);
  return 0;
}

async function runClose(calls: readonly CliCloseStep[], context: RunContext): Promise<number> {
  const items: CliCloseItem[] = [];
  let failure: CliError | undefined;
  for (const step of calls) {
    const response = await context.call.call(step.op, step.params);
    if (!response.ok && failure === undefined) failure = response.error;
    items.push(response.ok ? { session: step.session, ok: true } : { session: step.session, ok: false, error: response.error });
  }
  context.writeOut(formatCloseItems(items, context.mode));
  return failure === undefined ? 0 : cliExitCodeOf(failure);
}

async function acknowledge(call: CliCaller, receipts: Map<string, Receipt>) {
  for (const [session, { received, phase }] of receipts) await call.call("session/report_wait", { session, received, ...(phase && { phase }) });
}

async function runWait(sessions: readonly string[], any: boolean, timeoutSeconds: number, context: RunContext): Promise<number> {
  const outcome = await waitForSessions({
    targets: sessions.map((session) => ({ session })),
    any,
    timeoutMs: timeoutSeconds * SECOND_MS,
    call: context.call,
    scheduler: context.scheduler,
    now: context.now,
  });
  const stopped = waitStopped(outcome, context);
  if (stopped !== undefined) return stopped;
  const receipts = new Map<string, Receipt>();
  const items = await Promise.all(outcome.items.map((item) => withReply(context.call, item, receipts)));
  context.writeOut(formatWaitItems(items, outcome.timed_out, context.mode));
  await acknowledge(context.call, receipts);
  return 0;
}

export { CLI_OPS, CLI_SUBCOMMANDS, getCliAbpParamsSchema, getCliOpSpec, isCliCallableOp, renderCommandHelp, renderHelpText, renderSkillDoc } from "./catalog.js";
export { type CliClientOptions, type CliClientResult, CliSocketClient } from "./client.js";
export { type CliError, cliExitCodeOf, formatCliError, formatCliSuccess, type OutputMode, shouldUseJson } from "./output.js";
export { type CliAction, type CliGlobalMeta, type ParseCliOptions, parseCliArgs } from "./parse.js";

async function importProject(a: Extract<CliAction, { kind: "topic_repo" }>, context: RunContext, entries: { device: string; workspace: string; note: string }[]) {
  const added = await context.call.call("repo/add", { path: a.ref, ...(a.device && { device: a.device }) });
  if (!added.ok) return context.fail(added.error);
  const parsed = OPS["repo/add"].result.safeParse(added.result);
  if (!parsed.success) return context.fail(internal("Malformed workspace"));
  const { id: workspace, device } = parsed.data.workspace;
  const existing = entries.find((e) => e.workspace === workspace && e.device === device);
  if (!existing) entries.push({ device, workspace, note: a.note ?? "" });
  else if (a.note !== undefined) existing.note = a.note;
  return undefined;
}
