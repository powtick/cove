// Session operations over a domain's ABP link (docs/architecture/api.md §3.1): prompts,
// steering, slash commands, queue control, interrupts, interaction responses, config changes,
// two-step rewind/fork, rename, close, and `_cove/request/get` reconciliation for `result_unknown`.
// Takes `HubDataRuntime` explicitly so unit tests drive every operation in process against MockHub.

import {
  type Answer,
  type CommandParams,
  type Ext,
  ForkPreviewSchema,
  type InputPart,
  type InputReceipt,
  InputReceiptSchema,
  type Interaction,
  JsonObjectSchema,
  type JsonValue,
  METHODS,
  RespondResultSchema,
  RewindPreviewSchema,
  SessionResultSchema,
} from "@agent-bridge/protocol";
import { SHARED_CONSTANTS } from "@cove/backend/ops";
import type * as z from "zod";
import type { Step } from "../conversation";
import { call } from "./cove";
import type { SessionFeeds } from "./feeds";
import type { HubDataRuntime } from "./hub";
import { CoveError, type DomainLink } from "./link";
import { scoped, unscoped } from "./view";

export type RewindPreview = z.output<typeof RewindPreviewSchema>;
export type ForkPreview = z.output<typeof ForkPreviewSchema>;
export type SessionResult = z.output<typeof SessionResultSchema>;

/** Protocol-free answer shape used by UI question cards. */
export interface QuestionReplyAnswer {
  readonly question: string;
  readonly options?: readonly string[];
  readonly text?: string;
}

export interface IdGenerator {
  next(): string;
}

const DEFAULT_IDS: IdGenerator = {
  next: () => crypto.randomUUID(),
};

/** Resolves the hub id, session id and ready link for a scoped session key. */
export function readyLinkFor(runtime: HubDataRuntime, sessionKey: string): { hubId: string; id: string; link: DomainLink } {
  const parsed = unscoped(sessionKey);
  if (!parsed) throw new CoveError("invalid_params", { session: sessionKey });
  const link = runtime.link(parsed.hub);
  if (!link?.ready) throw new CoveError("not_connected");
  return { hubId: parsed.hub, id: parsed.id, link };
}

function expectSchema<S extends z.ZodType>(schema: S, raw: JsonValue, method: string): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new CoveError("bad_response", { method, issue: parsed.error.issues[0]?.message ?? "" });
  return parsed.data;
}

/** Older hubs omit this value. A domain may lower the limit, never raise the client's ceiling. */
export function itemContentLimit(runtime: HubDataRuntime | null, session: string): number {
  const hub = unscoped(session)?.hub;
  const limit = hub && runtime?.store.getState().domains[hub]?.hello?.constants.item_content_max_bytes;
  const maximum = SHARED_CONSTANTS.item_content_max_bytes;
  return limit ? Math.min(limit, maximum) : maximum;
}

/** Each page belongs to the session that owns this item, even in a child agent's transcript. */
export async function itemContent(runtime: HubDataRuntime, source: NonNullable<Step["source"]>, field: string, offset: number, length: number) {
  const { id, link } = readyLinkFor(runtime, source.session);
  const method = "item/content";
  const raw = await link.command({ method, params: { session: id, item: source.item, field, offset, length } });
  return expectSchema(METHODS[method].result, raw, method);
}

/** Extracts the `request_id` when a write outcome is unknown (`result_unknown`, or lost in flight). */
export function unknownRequestId(error: unknown, sentRequestId?: string): string | undefined {
  if (!(error instanceof CoveError)) return undefined;
  if (error.name === "result_unknown") {
    const id = typeof error.data.request_id === "string" && error.data.request_id.length > 0 ? error.data.request_id : sentRequestId;
    return id ?? "unknown";
  }
  if (sentRequestId && (error.name === "connection_lost" || error.name === "timed_out")) return sentRequestId;
  return undefined;
}

/** The receipt distinguishes immediate delivery from a queued message awaiting its timeline entry. */
export async function sendAgentMessage(runtime: HubDataRuntime, sessionKey: string, agent: string, text: string, idempotencyKey: string) {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const method = "session/agent_message";
  const raw = await link.command({ method, params: { session: id, agent, text, idempotency_key: idempotencyKey } });
  return expectSchema(METHODS[method].result, raw, method);
}

/** Omitting the task requests all background shell commands. Completion comes from the subscription. */
export async function stopBackground(runtime: HubDataRuntime, sessionKey: string, task: string | undefined, idempotencyKey: string) {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const method = "session/background_stop";
  const raw = await link.command({ method, params: { session: id, ...(task === undefined ? { all: true } : { task }), idempotency_key: idempotencyKey } });
  expectSchema(METHODS[method].result, raw, method);
}

/** `session/prompt`: starts a turn or queues while busy. */
export async function sendPrompt(
  runtime: HubDataRuntime,
  sessionKey: string,
  parts: readonly InputPart[],
  options: { whenBusy?: "queue" | "reject"; inputId?: string; ids?: IdGenerator; ext?: Ext } = {},
): Promise<InputReceipt> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const inputId = options.inputId ?? (options.ids ?? DEFAULT_IDS).next();
  const raw = await link.command({
    method: "session/prompt",
    params: {
      session: id,
      input_id: inputId,
      parts: [...parts],
      ...(options.whenBusy ? { when_busy: options.whenBusy } : {}),
      ...(options.ext ? { ext: options.ext } : {}),
    },
  });
  return expectSchema(InputReceiptSchema, raw, "session/prompt");
}

/** `session/steer`: injects input into the running turn. */
export async function steerPrompt(runtime: HubDataRuntime, sessionKey: string, parts: readonly InputPart[], options: { inputId?: string; ids?: IdGenerator; ext?: Ext } = {}): Promise<InputReceipt> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const inputId = options.inputId ?? (options.ids ?? DEFAULT_IDS).next();
  const raw = await link.command({
    method: "session/steer",
    params: { session: id, input_id: inputId, parts: [...parts], ...(options.ext ? { ext: options.ext } : {}) },
  });
  return expectSchema(InputReceiptSchema, raw, "session/steer");
}

/** `session/command`: invokes an agent slash command (`name` without leading slash). */
export async function runSlashCommand(runtime: HubDataRuntime, sessionKey: string, name: string, args?: string, options: { inputId?: string; ids?: IdGenerator } = {}): Promise<InputReceipt> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const inputId = options.inputId ?? (options.ids ?? DEFAULT_IDS).next();
  const cleanName = name.replace(/^\//, "");
  const cleanArgs = args?.trim();
  const raw = await link.command({
    method: "session/command",
    params: { session: id, input_id: inputId, name: cleanName, ...(cleanArgs ? { args: cleanArgs } : {}) },
  });
  return expectSchema(InputReceiptSchema, raw, "session/command");
}

/** `input/cancel`: withdraws a queued or unknown pending input (or hub offline input). */
export async function cancelPendingInput(runtime: HubDataRuntime, sessionKey: string, inputId: string, all = false) {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const raw = await link.command({ method: "input/cancel", params: { session: id, input_id: inputId, ...(all && { all: true }) } });
  return expectSchema(METHODS["input/cancel"].result, raw, "input/cancel").returned;
}

/** `input/resume`: resumes the queue, without replaying any input of unknown delivery. */
export async function resumeInputQueue(runtime: HubDataRuntime, sessionKey: string, retry?: CommandParams<"input/resume">["retry"]): Promise<void> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  await link.command({ method: "input/resume", params: { session: id, ...(retry ? { retry } : {}) } });
}

/** `input/send_now`: delivers a queued input immediately (steering while working). */
export async function sendPendingInputNow(runtime: HubDataRuntime, sessionKey: string, inputId: string): Promise<void> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  await link.command({ method: "input/send_now", params: { session: id, input_id: inputId } });
}

/** `session/interrupt`: stops the running turn (only `turn`, when given). */
export async function interruptSession(runtime: HubDataRuntime, sessionKey: string, options: { ids?: IdGenerator; turn?: string } = {}) {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const turn = options.turn === undefined ? {} : { turn: options.turn };
  const raw = await link.command({ method: "session/interrupt", params: { session: id, ...turn, idempotency_key: (options.ids ?? DEFAULT_IDS).next() } });
  return expectSchema(METHODS["session/interrupt"].result, raw, "session/interrupt").returned;
}

/** `session/set_config`: updates a session configuration option (model, effort, mode, etc.). */
export async function setSessionConfig(runtime: HubDataRuntime, sessionKey: string, configId: string, value: string, options: { ids?: IdGenerator } = {}): Promise<void> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  await link.command({ method: "session/set_config", params: { session: id, id: configId, value, idempotency_key: (options.ids ?? DEFAULT_IDS).next() } });
}

/** `session/set_meta`: renames a session. */
export async function renameSession(runtime: HubDataRuntime, sessionKey: string, title: string, options: { ids?: IdGenerator } = {}): Promise<void> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  await link.command({ method: "session/set_meta", params: { session: id, title, idempotency_key: (options.ids ?? DEFAULT_IDS).next() } });
}

/** `session/close`: ends and archives a live session (no confirmation modal). */
export async function closeSession(runtime: HubDataRuntime, sessionKey: string, options: { ids?: IdGenerator; idempotencyKey?: string } = {}): Promise<void> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const key = options.idempotencyKey ?? (options.ids ?? DEFAULT_IDS).next();
  await link.command({ method: "session/close", params: { session: id, mode: "terminate", idempotency_key: key } });
}

/** Structured reply to an open ABP interaction card. */
export type InteractionReply =
  | { readonly kind: "dialog"; readonly optionId: string; readonly persist: boolean }
  | { readonly kind: "permission"; readonly optionId?: string; readonly optionKind?: "allow_once" | "deny"; readonly persist?: boolean; readonly reason?: string }
  | { readonly kind: "question"; readonly answers?: readonly QuestionReplyAnswer[]; readonly action?: "accept" | "decline" }
  | { readonly kind: "plan"; readonly optionId?: string; readonly reason?: string }
  | { readonly kind: "form"; readonly action: "accept" | "decline"; readonly values?: Readonly<Record<string, unknown>> };

type RespondParams = CommandParams<"interaction/respond">;

function resolvePermissionOption(interaction: Interaction, reply: Extract<InteractionReply, { kind: "permission" }>): string | undefined {
  if (reply.optionId) return reply.optionId;
  if (reply.optionKind === "deny") return interaction.options.find((o) => o.kind === "deny" || o.kind === "deny_always")?.id;
  return interaction.options.find((o) => o.kind === "allow_once")?.id ?? interaction.options[0]?.id;
}

function resolvePlanOption(interaction: Interaction, reply: Extract<InteractionReply, { kind: "plan" }>): string | undefined {
  if (reply.optionId) return reply.optionId;
  if (!reply.reason) return undefined;
  return interaction.options.find((o) => o.requires_text)?.id ?? interaction.options.find((o) => o.kind === "deny")?.id;
}

function toAbpAnswers(answers: readonly QuestionReplyAnswer[] | undefined): Answer[] | undefined {
  if (!answers) return undefined;
  return answers.map((a) => ({
    question: a.question,
    ...(a.options ? { options: [...a.options] } : {}),
    ...(a.text === undefined ? {} : { text: a.text }),
  }));
}

export function buildRespondParams(base: RespondParams, interaction: Interaction, reply: InteractionReply): RespondParams {
  if (reply.kind === "dialog") return { ...base, option: reply.optionId, ...(reply.persist ? { allow_persist: true } : {}) };
  if (reply.kind === "permission") return permissionResponse(base, interaction, reply);
  if (reply.kind === "question") {
    if (reply.action === "decline") return { ...base, action: "decline" };
    const answers = toAbpAnswers(reply.answers);
    return { ...base, action: "accept", ...(answers ? { answers } : {}) };
  }
  if (reply.kind === "plan") {
    const option = resolvePlanOption(interaction, reply);
    return { ...base, ...(option ? { option } : {}), ...(reply.reason ? { reason: reply.reason } : {}) };
  }
  if (reply.action === "decline") return { ...base, action: "decline" };
  const parsedValues = reply.values ? JsonObjectSchema.safeParse(reply.values) : undefined;
  return { ...base, action: "accept", ...(parsedValues?.success ? { values: parsedValues.data } : {}) };
}

/** `interaction/respond`: answers an open interaction. */
export async function respondInteraction(runtime: HubDataRuntime, sessionKey: string, interaction: Interaction, reply: InteractionReply, options: { ids?: IdGenerator; idempotencyKey?: string } = {}) {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const key = options.idempotencyKey ?? (options.ids ?? DEFAULT_IDS).next();
  const base: RespondParams = { session: id, interaction: interaction.id, occurrence: interaction.occurrence, idempotency_key: key };
  const raw = await link.command({ method: "interaction/respond", params: buildRespondParams(base, interaction, reply) });
  return expectSchema(RespondResultSchema, raw, "interaction/respond");
}

/** Step 1 of `session/rewind`: asks the hub which turns and file options a rewind before `toTurnId` affects. */
export async function previewRewind(runtime: HubDataRuntime, sessionKey: string, toTurnId: string): Promise<RewindPreview> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const raw = await link.command({ method: "session/rewind", params: { session: id, to: toTurnId, preview: true } });
  return expectSchema(RewindPreviewSchema, raw, "session/rewind");
}

/** Step 2 of `session/rewind`: hide the removed turns on success. Only reset can request the new epoch. */
export async function confirmRewind(
  runtime: HubDataRuntime,
  sessionKey: string,
  preview: Pick<RewindPreview, "token" | "turns">,
  files: "restore" | "keep",
  options: { ids?: IdGenerator; idempotencyKey?: string; feeds?: Pick<SessionFeeds, "confirmedRewind" | "expectFork"> | null } = {},
): Promise<void> {
  const { hubId, id, link } = readyLinkFor(runtime, sessionKey);
  const epoch = link.engine?.session(id)?.cursor.epoch;
  const key = options.idempotencyKey ?? (options.ids ?? DEFAULT_IDS).next();
  await link.command({ method: "session/rewind", params: { session: id, token: preview.token, files, idempotency_key: key } });
  if (epoch !== undefined) options.feeds?.confirmedRewind(hubId, id, epoch, preview.turns);
}

/** Step 1 of `session/fork`: previews forking from `atTurnId`. */
export async function previewFork(runtime: HubDataRuntime, sessionKey: string, atTurnId: string): Promise<ForkPreview> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  const raw = await link.command({ method: "session/fork", params: { session: id, at: atTurnId, preview: true } });
  return expectSchema(ForkPreviewSchema, raw, "session/fork");
}

/** Step 2 of `session/fork`: confirms the fork and returns the new scoped session id and result. */
export async function confirmFork(
  runtime: HubDataRuntime,
  sessionKey: string,
  preview: ForkPreview,
  options: { ids?: IdGenerator; idempotencyKey?: string; feeds?: Pick<SessionFeeds, "confirmedRewind" | "expectFork"> | null } = {},
): Promise<{ scopedId: string; result: SessionResult }> {
  const { hubId, id, link } = readyLinkFor(runtime, sessionKey);
  const key = options.idempotencyKey ?? (options.ids ?? DEFAULT_IDS).next();
  const raw = await link.command({ method: "session/fork", params: { session: id, token: preview.token, idempotency_key: key } });
  const result = expectSchema(SessionResultSchema, raw, "session/fork");
  options.feeds?.expectFork(hubId, result.session.id, preview.turns);
  return { scopedId: scoped(hubId, result.session.id), result };
}

/** `_cove/request/get`: reconciles a `result_unknown` request without replaying it. */
export async function getRequestStatus(runtime: HubDataRuntime, hubId: string, requestId: string) {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  return call(link, "request/get", { request_id: requestId });
}

function permissionResponse(base: RespondParams, interaction: Interaction, reply: Extract<InteractionReply, { kind: "permission" }>): RespondParams {
  const option = resolvePermissionOption(interaction, reply);
  return { ...base, ...(option ? { option } : {}), ...(reply.persist ? { allow_persist: true } : {}), ...(reply.reason ? { reason: reply.reason } : {}) };
}
