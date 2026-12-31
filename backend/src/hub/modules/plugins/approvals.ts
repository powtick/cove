// One durable question per call. An in-memory waiter is only a shortcut for a quick answer.
import type { JsonObject } from "@agent-bridge/protocol";
import type { OpParams, PluginTool, PluginToolResult } from "../../../ops/index.js";
import type { Scheduler, TimerHandle } from "../../../platform/clock.js";
import type { SqlDatabase } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { PLUGIN_APPROVAL_SWEEP_MS, PLUGIN_APPROVAL_TTL_MS, PLUGIN_APPROVAL_WAIT_MS, PLUGIN_PREVIEW_TIMEOUT_MS, PLUGIN_TOOL_TIMEOUT_MS } from "../../../shared/constants.js";
import type { Logger } from "../../../shared/log.js";
import { type Entry, writeEntries } from "../../db/repos/inbox.js";
import { type FrozenCall, finishApproval, pendingApproval, saveApproval, staleApprovals } from "../../db/repos/plugin-approvals.js";
import type { PluginRow } from "../../db/repos/plugins.js";
import { ok, refuse } from "../../outcome.js";
import { preview } from "../../sessions/reply.js";
import { choose, makeCard, visible } from "./cards.js";
import type { Plugins } from "./service.js";
import { toolResult } from "./tools.js";

export interface ApprovalPorts {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  readonly log: Logger;
  readonly inboxChanged: (ids: string[]) => Promise<void>;
  readonly announce: (id: string, session: string | undefined, at: string, closed: boolean) => Promise<void>;
  readonly tell: (id: string, session: string, text: string) => Promise<boolean>;
}

const action = (call: FrozenCall) => call.card.plugin + " · " + visible(call.tool.title);
const reply = (text: string, isError = false): PluginToolResult => ({ content: [{ type: "text", text }], ...(isError && { isError }) });
const unknown = () => reply("The outcome is uncertain. Check the service before taking any further action. Do not retry.", true);
const sessionOf = (call: FrozenCall) => (typeof call.caller.session === "string" ? call.caller.session : undefined);
const messageOf = (result: PluginToolResult) => result.content.map((item) => (item.type === "text" ? item.text : "[image]")).join("\n");

function entry(id: string, call: FrozenCall, at: string): Entry {
  return {
    key: "plugin/" + id,
    kind: "pending",
    request: id,
    occurrence: id,
    revision: 1,
    interaction_kind: "plugin",
    plugin: call.plugin,
    plugin_name: call.card.plugin,
    session: sessionOf(call),
    reason: typeof call.caller.device === "string" ? visible(call.caller.device) + " · " + action(call) : action(call),
    waits: true,
    preview: preview(call.card.title),
    state: "open",
    event_at: at,
  };
}

export class Approvals {
  readonly #waiting = new Map<string, (result: PluginToolResult) => void>();
  #timer?: TimerHandle;
  constructor(
    private readonly deps: ApprovalPorts,
    private readonly plugins: Pick<Plugins, "call" | "confirmed">,
  ) {}

  async start() {
    await this.sweep(true);
    await this.sweep(false);
    this.#timer = this.deps.scheduler.scheduleEvery(() => {
      this.sweep(false).catch(() => this.deps.log.error("plugin_approval_expiry_failed", {}));
    }, PLUGIN_APPROVAL_SWEEP_MS);
  }
  stop() {
    this.#timer?.cancel();
    for (const resolve of this.#waiting.values()) resolve(reply("Hub stopping. Check the inbox. Do not retry."));
  }
  async sweep(restart: boolean) {
    const { db, clock, log } = this.deps;
    const stale = await staleApprovals(db, clock.now(), restart).catch(() => {
      log.error("plugin_approval_scan_failed", { restart });
      return [];
    });
    for (const { id, read } of stale) {
      try {
        await this.#finish(id, read(), restart ? unknown() : reply("Approval expired. The tool did not run.", true), true);
      } catch {
        log.error("plugin_approval_recovery_failed", { request_id: id, restart });
      }
    }
  }

  async ask(row: PluginRow, tool: PluginTool, args: JsonObject, caller: JsonObject): Promise<PluginToolResult> {
    const { db, newId, clock, scheduler } = this.deps;
    const params = { name: tool.name, arguments: args, caller };
    const preview = await this.plugins.call(row.id, "tools/preview", params, PLUGIN_PREVIEW_TIMEOUT_MS);
    if (!preview.ok && preview.reason !== "unsupported") return reply(preview.message, true);
    let card: ReturnType<typeof makeCard>;
    try {
      card = makeCard(tool, args, preview.ok ? preview.result : undefined, {
        plugin: visible(row.manifest.name),
        ...(row.account && { account: visible(row.account.name) }),
        ...(typeof caller.device === "string" && { device: visible(caller.device) }),
      });
    } catch (error) {
      return reply(error instanceof Error ? error.message : "Invalid approval card.", true);
    }
    const call: FrozenCall = {
      ...params,
      plugin: row.id,
      folder: row.folder,
      account: row.account?.id ?? null,
      tool,
      card,
    };
    const id = newId();
    const now = clock.now();
    const at = now.toISOString();
    const ids = await db.transaction(async (tx) => {
      await saveApproval(tx, id, call, now, new Date(now.getTime() + PLUGIN_APPROVAL_TTL_MS));
      return writeEntries(tx, [entry(id, call, at)], () => id, now);
    });
    const answer = new Promise<PluginToolResult>((resolve) => {
      const timer = scheduler.scheduleOnce(() => {
        this.#waiting.delete(id);
        resolve(reply("Approval pending. Do not retry. The result will follow in the session or inbox. Request " + id));
      }, PLUGIN_APPROVAL_WAIT_MS);
      this.#waiting.set(id, (result) => {
        timer.cancel();
        this.#waiting.delete(id);
        resolve(result);
      });
    });
    this.#publish(ids, id, call, at, false);
    return answer;
  }

  async get(id: string) {
    const call = await pendingApproval(this.deps.db, id, this.deps.clock.now(), false);
    return call ? ok({ result: call.card }) : refuse("expired");
  }

  async answer(p: OpParams<"plugin/answer">) {
    const { db, clock } = this.deps;
    const pending = await pendingApproval(db, p.approval, clock.now(), false);
    if (!pending) return refuse("expired");
    let selected: ReturnType<typeof choose> | undefined;
    try {
      if (p.allow) selected = choose(pending, p.choices);
      else if (p.choices) return refuse("invalid_arguments", { reason: "A return cannot select options." });
    } catch (error) {
      return refuse("invalid_arguments", { reason: error instanceof Error ? error.message : "Invalid choices." });
    }
    const call = await pendingApproval(db, p.approval, clock.now(), true);
    if (!call) return refuse("expired");
    let result = reply(p.reason ? "Revise and resubmit.\n" + p.reason : "Declined.", true);
    if (selected) {
      try {
        const response = await this.plugins.confirmed({ ...call, arguments: selected.args }, PLUGIN_TOOL_TIMEOUT_MS);
        const parsed = toolResult(response);
        result = parsed.ok ? parsed.value : unknown();
      } catch {
        result = unknown();
      }
      if (Object.keys(selected.choices).length) result = { ...result, content: [{ type: "text", text: "Selected: " + JSON.stringify(selected.choices) }, ...result.content] };
    }
    await this.#finish(p.approval, call, result, p.allow && !!result.isError);
    return ok({ result: {} });
  }

  async #finish(id: string, call: FrozenCall, result: PluginToolResult, failed: boolean) {
    const { db, clock, tell } = this.deps;
    const now = clock.now();
    const at = now.toISOString();
    const session = sessionOf(call);
    const text = action(call) + " · " + messageOf(result);
    const waiting = this.#waiting.get(id);
    // Settle the quick result before yielding, so the deadline cannot take its place during a database write.
    waiting?.(result);
    // A closed session or an undeliverable result keeps a receipt in the inbox.
    const delivered = waiting !== undefined || (session !== undefined && (await tell(id, session, text).catch(() => false)));
    const retain = failed || !delivered;
    const ids = await db.transaction(async (tx) => {
      if (!(await finishApproval(tx, id))) return [];
      return writeEntries(
        tx,
        [{ ...entry(id, call, at), kind: failed ? "error" : "done", state: retain ? "open" : "gone", preview: retain ? text.replaceAll("\0", "\uFFFD") : undefined, waits: false, revision: 2 }],
        () => id,
        now,
      );
    });
    this.#publish(ids, id, call, at, true);
  }
  #publish(ids: string[], id: string, call: FrozenCall, at: string, closed: boolean) {
    const { inboxChanged, announce, log } = this.deps;
    Promise.all([inboxChanged(ids), announce(id, sessionOf(call), at, closed)]).catch(() => log.error("plugin_approval_publish_failed", { id }));
  }
}
