import type { PluginEvent, PluginEventInput, PluginInboxRule } from "../../../ops/index.js";
import type { SqlDatabase } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { insertPluginEvents } from "../../db/repos/plugin-events.js";
import { expireEvents, groupEvents, setInboxRule } from "../../db/repos/plugin-inbox.js";
import { accountRows, changePlugin, installation, lockPlugin, moveCursor } from "../../db/repos/plugins.js";
import type { Schedules } from "../../schedules/service.js";
import { eventBlocks } from "./cards.js";

export interface EventInbox {
  changed: (ids: readonly string[], arrivals?: boolean) => Promise<void>;
}
export interface EventPorts {
  readonly db: SqlDatabase;
  readonly newId: () => string;
  readonly clock: Clock;
  readonly received: (events: readonly PluginEvent[]) => void;
  readonly schedules?: Pick<Schedules, "admit" | "admitted"> | undefined;
  readonly eventInbox?: EventInbox | undefined;
}

type Result = PluginEvent | null | undefined;
interface Input {
  event: PluginEventInput;
  test: boolean;
}
interface Arrival extends Input {
  receipt: ReturnType<typeof Promise.withResolvers<Result>>;
}

export class PluginEvents {
  readonly #waiting = new Map<string, Arrival[]>();
  constructor(private readonly deps: EventPorts) {}

  async configure(plugin: string, rule: PluginInboxRule & { enabled: boolean }, version: number) {
    const { db, clock, eventInbox } = this.deps;
    const result = await db.transaction(async (tx) => {
      const row = await lockPlugin(tx, plugin);
      if (!row) return "gone" as const;
      if (row.version !== version) return "stale" as const;
      if (!row.manifest.events.some((e) => e.type === rule.type)) return "invalid" as const;
      const accounts = [row, ...(await accountRows(tx, [plugin]))].flatMap((s) => s.account?.id ?? []);
      if (rule.account && !accounts.includes(rule.account)) return "invalid" as const;
      if (rule.sources?.some((s) => (s.account ? !accounts.includes(s.account) : accounts.length > 1 && !rule.account))) return "invalid" as const;
      const sources = rule.sources?.map((s) => ({ ...s, account: s.account ?? rule.account ?? accounts[0] }));
      const ids = await setInboxRule(tx, plugin, { ...rule, sources }, clock.now(), row.account?.id);
      await changePlugin(tx, plugin, {}, clock.now());
      return ids;
    });
    if (typeof result === "string") return result;
    if (result.length) await eventInbox?.changed(result);
    return "ok" as const;
  }

  async expire(before: Date, limit: number) {
    const { db, clock, eventInbox } = this.deps;
    const { ids, count } = await db.transaction((tx) => expireEvents(tx, before, limit, clock.now()));
    if (ids.length) await eventInbox?.changed(ids);
    return count;
  }

  /** One commit and cursor movement for concurrent RPCs. Every caller still waits for durability. */
  keep(plugin: string, event: PluginEventInput, test: boolean) {
    const receipt = Promise.withResolvers<Result>();
    const arrival = { event, test, receipt };
    const batch = this.#waiting.get(plugin);
    if (batch) batch.push(arrival);
    else {
      const items = [arrival];
      this.#waiting.set(plugin, items);
      queueMicrotask(() => {
        this.#waiting.delete(plugin);
        this.#flush(plugin, items).catch((error) => {
          for (const item of items) item.receipt.reject(error);
        });
      });
    }
    return receipt.promise;
  }

  async #flush(plugin: string, items: Arrival[]) {
    const result = await this.#store(plugin, items, false);
    const stored = new Map(result?.events.map((e) => [e.id, e]));
    for (const item of items) {
      const id = result?.idsByItem.get(item);
      item.receipt.resolve(id ? (stored.get(id) ?? null) : undefined);
    }
  }

  /** An explicit RPC page is all-or-nothing. A bad last member cannot advance its cursor. */
  async batch(plugin: string, events: PluginEventInput[]) {
    return (
      (await this.#store(
        plugin,
        events.map((event) => ({ event, test: false })),
        true,
      )) !== undefined
    );
  }

  async #store(plugin: string, items: Input[], atomic: boolean) {
    const { db, clock, newId, eventInbox, received } = this.deps;
    const result = await db.transaction(async (tx) => {
      const row = await lockPlugin(tx, plugin);
      if (!row) return;
      const now = clock.now();
      const types = new Set(row.manifest.events.map((e) => e.type));
      const valid = items.filter((i) => types.has(i.event.type));
      if (atomic && valid.length !== items.length) return;
      // Allocate feed ids only after taking the installation lock, in commit order.
      const idsByItem = new Map<Input, string>();
      const events = await insertPluginEvents(
        tx,
        installation(row),
        valid.map((item) => {
          const id = newId();
          idsByItem.set(item, id);
          return { id, test: item.test, event: { ...item.event, blocks: eventBlocks(item.event.blocks) } };
        }),
        now,
        { account: row.account, extra: !!row.installation },
      );
      const eligible = events.filter((e) => !e.actor?.me);
      const admissions = eligible.length && row.enabled ? await this.deps.schedules?.admit(tx, eligible) : undefined;
      const ids = eventInbox
        ? await groupEvents(
            tx,
            { ...row, id: installation(row) },
            eligible.filter((e) => !admissions?.accepted.has(e.id)),
            newId,
            now,
          )
        : [];
      const cursor = valid.reverse().find((i) => i.event.cursor !== undefined)?.event.cursor;
      if (cursor !== undefined) await moveCursor(tx, plugin, cursor);
      return { events, ids, idsByItem, admissions };
    });
    if (result?.admissions) this.deps.schedules?.admitted(result.admissions);
    if (result?.events.length) received(result.events);
    if (result?.ids.length) await eventInbox?.changed(result.ids, true);
    return result;
  }
}
