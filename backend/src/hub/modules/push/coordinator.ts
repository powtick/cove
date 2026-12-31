import type { EventEnvelope } from "@agent-bridge/protocol";
import type { OpParams } from "../../../ops/index.js";
import { ApnsRejected, type MobilePush } from "../../../platform/apns.js";
import type { Scheduler, TimerHandle } from "../../../platform/clock.js";
import type { SecretBox } from "../../../platform/crypto.js";
import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { CLEANUP_BATCH, CLEANUP_INTERVAL_MS, NOTIFICATIONS_KEEP_DAYS, PLUGIN_EVENT_NOTICE_MS } from "../../../shared/constants.js";
import { runDetached } from "../../../shared/detached.js";
import type { PushMessage } from "../../../shared/schemas/push.js";
import { priorToPage } from "../../db/abp-store/background.js";
import { getClient, setNotifyPrefs } from "../../db/repos/clients.js";
import { getJobByKey, type JobRow } from "../../db/repos/jobs.js";
import { type Notice, occurrenceReceipt } from "../../db/repos/notification-model.js";
import {
  activeNotices,
  desktopSnapshot,
  type NoticeDelivery,
  noticeInfo,
  noticesByKey,
  notificationSession,
  posted,
  type Recipient,
  recipients,
  rememberOccurrences,
  retire,
  retiredKeys,
  type SessionInfo,
  taskNotices,
  writeNotices,
  writeRecipients,
} from "../../db/repos/notifications.js";
import { pluginNotices } from "../../db/repos/plugin-notices.js";
import { forgetPushClient, pushRegistration, pushTargets, registerPush } from "../../db/repos/push-clients.js";
import type { ClosingReason } from "../../gateway/gateway.js";
import type { JobOutcome } from "../../jobs/runner.js";
import { PageTurns } from "../../notices/ends.js";
import { notificationIdentity, notificationKey } from "../../notices/identity.js";
import { pageNotices } from "../../notices/page.js";
import { ok, refuse } from "../../outcome.js";
import type { Presence } from "../../presence.js";
import { address, newestNotices, planDelivery } from "./policy.js";
import { cancelSends, enqueue, jobTarget, postponeEscalations } from "./queue.js";
import { NotifyStreams } from "./streams.js";

interface PushDeps {
  db: SqlDatabase;
  clock: Clock;
  scheduler: Scheduler;
  domain: string;
  newId: () => string;
  box: SecretBox;
  wake: () => void;
  presence: Presence;
  mobile?: MobilePush | undefined;
}

const DONE = { kind: "done" } as const;

class ApnsUnconfigured extends Error {
  constructor() {
    super("apns_unconfigured");
    this.name = this.message;
  }
}

function mobileMessage(n: Notice, recipient: Recipient, keyId: string, withdraw: boolean): PushMessage {
  // An accepted alert may have outlived the worker that sent it. Reconcile this id silently on ambiguous retries.
  const wasAttempted = recipient.attempted === n.id;
  const previous = withdraw ? (wasAttempted ? recipient.previous : (recipient.attempted ?? recipient.previous)) : (recipient.previous ?? (wasAttempted ? n.id : null));
  return {
    domain: n.domain,
    session: n.session,
    request: n.request,
    occurrence: n.occurrence,
    id: n.id,
    kind: n.kind,
    key_id: keyId,
    action: withdraw ? "withdrawn" : previous ? "updated" : "posted",
    ...(previous && { previous_id: previous }),
  };
}

function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - NOTIFICATIONS_KEEP_DAYS);
  return cutoff;
}

export class PushCoordinator {
  readonly presence: Presence;
  readonly #streams: NotifyStreams;
  #tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly deps: PushDeps) {
    this.presence = deps.presence;
    this.#streams = new NotifyStreams(deps.scheduler, (key) => this.presence.disconnect(key));
  }

  // Order committed changes and SSE snapshots. No network I/O holds a transaction or the publisher queue.
  #serial<T>(work: () => Promise<T> | T): Promise<T> {
    const next = this.#tail.then(work);
    this.#tail = next.catch(() => undefined);
    return next;
  }

  register(client: string, p: OpParams<"push/register">) {
    return registerPush(this.deps, client, p);
  }

  async unregister(client: string) {
    return this.deps.db.transaction(async (tx) => {
      const who = await getClient(tx, client);
      if (who?.kind !== "ios") return refuse("forbidden");
      await forgetPushClient(tx, client);
      return ok({ result: {} });
    });
  }

  /** The whole computer's activity, whichever window it is in. */
  async reportDesktop(client: string, active: boolean) {
    const connection = this.#streams.presenceKey(client);
    if (connection === undefined) return refuse("forbidden");
    this.presence.report(connection, client, { active, sessions: [] }, this.deps.clock.now().getTime());
    if (active) await this.attended(client, []);
    return ok({ result: {} });
  }

  /** The person is at this client, with these sessions on screen: what they see needs no reminder. */
  async attended(client: string, sessions: readonly string[]): Promise<void> {
    const now = this.deps.clock.now();
    await this.#serial(() => postponeEscalations(this.deps.db, client, now));
    for (const session of sessions) await this.seen(session, now.toISOString());
  }

  closeStreams(reason: ClosingReason, clients?: readonly string[]) {
    return this.#serial(() => this.#streams.close(reason, clients));
  }

  prefs(client: string, prefs: OpParams<"client/set_notify_prefs">["prefs"]) {
    return this.#serial(async () => {
      const { db, clock } = this.deps;
      const removed = await db.transaction(async (tx) => {
        if (!(await setNotifyPrefs(tx, client, prefs, clock.now()))) return undefined;
        return tx.query(
          `delete from notification_deliveries r using notifications n,clients c where r.notification_key=n.key and r.client_id=$1 and c.id=r.client_id
           and c.kind='desktop' and n.state='posted' and not (case n.kind when 'pending' then c.notify_pending when 'done' then c.notify_done else c.notify_error end)
           returning n.id`,
          [client],
        );
      });
      if (!removed) return refuse("not_found");
      if (removed.count) this.#streams.send(client, "withdrawn", { ids: removed.rows.map((r) => r.id) });
      return ok({ result: { prefs } });
    });
  }

  open(client: string, signal: AbortSignal) {
    return this.#serial(async () => {
      const who = await getClient(this.deps.db, client);
      if (!who || who.revoked_at) return refuse("credential_revoked");
      if (who.kind !== "desktop") return refuse("forbidden");
      const items = await desktopSnapshot(this.deps.db, this.deps.domain, client);
      return ok(this.#streams.open(client, items, signal));
    });
  }

  async seen(session: string, through: string): Promise<void> {
    await this.#serial(async () => {
      const info = await notificationSession(this.deps.db, session);
      if (!info) return;
      const changes = await this.deps.db.transaction(async (tx) => {
        const notes = await activeNotices(tx, this.deps.domain, session, through);
        return this.#withdraw(tx, notes);
      });
      this.#publish(changes, info);
    });
  }

  async answered(session: string, request: string, occurrence: string): Promise<void> {
    await this.#serial(async () => {
      const { db, domain } = this.deps;
      const info = await notificationSession(db, session);
      if (!info) return;
      const changes = await db.transaction(async (tx) => {
        const key = notificationKey(domain, session, "pending", request);
        const n = (await noticesByKey(tx, domain, [key])).get(key);
        return n && !n.closed && n.occurrence === occurrence ? this.#withdraw(tx, [n]) : [];
      });
      this.#publish(changes, info);
    });
  }

  /** Only routing identifiers leave the hub. Neither arguments nor the card appear in an alert. */
  async pluginApproval(id: string, session: string | undefined, at: string, closed: boolean) {
    const { domain } = this.deps;
    const location = { domain, session: session ?? id, request: id, occurrence: id };
    const notice: Notice = { ...location, ...notificationIdentity(location, "pending"), kind: "pending", revision: closed ? 2 : 1, closed, event_at: at, interaction_kind: "plugin" };
    await this.#serial(() => this.#report(notice));
  }

  readonly #events = new Set<string>();
  #eventTimer: TimerHandle | undefined;

  queuePluginEvents(ids: readonly string[]) {
    for (const id of ids) this.#events.add(id);
    this.#eventTimer ??= this.deps.scheduler.scheduleOnce(() => runDetached("plugin_notices", this.flushPluginEvents()), PLUGIN_EVENT_NOTICE_MS);
  }

  async flushPluginEvents() {
    this.#eventTimer?.cancel();
    this.#eventTimer = undefined;
    const ids = [...this.#events];
    this.#events.clear();
    await this.pluginEvents(ids);
    await this.#tail;
  }

  /** Snapshot the latest committed membership, including a dismissal during the burst window. */
  async pluginEvents(ids: readonly string[]) {
    if (!ids.length) return;
    await this.#serial(async () => {
      const { domain, db, newId, clock } = this.deps;
      const info = { title: "Cove", device: "", agent: "cove" };
      const changes = await db.transaction(async (tx) => {
        const groups = await pluginNotices(tx, ids, newId);
        if (!groups.length) return [];
        const pending = groups.map(({ id, active }) => {
          const location = { domain, session: id, request: id, occurrence: id };
          return { ...location, ...notificationIdentity(location, "pending"), active };
        });
        const keys = pending.map((item) => item.key);
        const before = await noticesByKey(tx, domain, keys);
        const was = await recipients(tx, keys);
        const routing = { targets: await pushTargets(tx), info, presence: this.presence, now: clock.now().getTime() };
        const changes: NoticeDelivery[] = [];
        for (const { active, ...identity } of pending) {
          const old = before.get(identity.key);
          if (!active && !old) continue;
          const notice: Notice = {
            ...identity,
            kind: "pending",
            revision: (old?.revision ?? 0) + 1,
            closed: !active,
            event_at: active?.at ?? clock.now().toISOString(),
            interaction_kind: "plugin_event",
            event: active?.event,
          };
          const change = planDelivery(notice, old, was.get(identity.key) ?? [], routing);
          if (change) changes.push(change);
        }
        await this.#save(tx, changes);
        return changes;
      });
      this.#publish(changes, info);
    });
  }

  /** A scheduled task's run that tells its own end; again when its answer came late. */
  async taskRun(run: {
    readonly task: string;
    readonly run: string;
    readonly session?: string | undefined;
    readonly ok: boolean;
    readonly reason?: string | undefined;
    readonly preview?: string | undefined;
    readonly at: string;
  }) {
    await this.#serial(async () => {
      const { domain } = this.deps;
      const kind = run.ok ? "done" : "error";
      const location = { domain, session: run.session ?? run.task, request: run.run, occurrence: run.at };
      const notice: Notice = {
        ...location,
        ...notificationIdentity(location, kind),
        kind,
        revision: 1,
        closed: false,
        event_at: run.at,
        preview: run.preview,
        task: { id: run.task, ...(run.reason !== undefined && { reason: run.reason }) },
      };
      await this.#report(notice);
    });
  }

  async #report(notice: Notice) {
    const { db, domain, clock } = this.deps;
    const told = await db.transaction(async (tx) => {
      const info = await noticeInfo(tx, notice);
      if (!info) return undefined;
      const old = (await noticesByKey(tx, domain, [notice.key])).get(notice.key);
      if (old) notice.revision = old.revision + 1;
      const was = old ? ((await recipients(tx, [notice.key])).get(notice.key) ?? []) : [];
      const change = planDelivery(notice, old, was, { targets: await pushTargets(tx), info, presence: this.presence, now: clock.now().getTime() });
      await this.#save(tx, change ? [change] : []);
      return change && { change, info };
    });
    if (told) this.#publish([told.change], told.info);
  }

  /** The user looked at the task. */
  async taskSeen(task: string): Promise<void> {
    await this.#serial(async () => {
      const { db, domain } = this.deps;
      const changes = await db.transaction(async (tx) => this.#withdraw(tx, await taskNotices(tx, domain, task)));
      const info = changes[0] && (await noticeInfo(db, changes[0].notice));
      if (info) this.#publish(changes, info);
    });
  }

  async #withdraw(tx: SqlRunner, notes: Notice[]) {
    const targets = await recipients(
      tx,
      notes.map((n) => n.key),
    );
    const changes = notes.map((n) => ({ notice: { ...n, closed: true }, clients: targets.get(n.key) ?? [] }));
    await this.#save(tx, changes);
    return changes;
  }

  /** The cursor and all decisions for this committed page advance in the same transaction. */
  async page(session: string, epoch: number, seq: number, events: EventEnvelope[]) {
    const { db, domain } = this.deps;
    const turns = new PageTurns({ domain, session, epoch }, events);
    const replyKeys = [...turns.replied.keys()];
    const prior = await priorToPage(db, session, epoch, events);
    const notices = pageNotices(domain, events, prior);
    await this.#serial(async () => {
      const page = await db.transaction(async (tx) => {
        await tx.query("update sessions set notify_epoch=$2,notify_seq=$3 where id=$1", [session, epoch, seq]);
        if (!notices.length && !replyKeys.length) return undefined;
        const before = await noticesByKey(tx, domain, [...notices.map((n) => n.key), ...replyKeys]);
        const info = await notificationSession(tx, session);
        if (!info) return undefined;
        const main = info.main === true;
        const found = main ? [...notices, ...(await turns.answeredLate(tx, before))] : notices;
        if (!found.length && !before.size) return undefined;
        const retired = await retiredKeys(
          tx,
          found.flatMap((n) => [n.key, occurrenceReceipt(n.id)]),
        );
        // Coalesce before dropping withdrawals. A failed input can have been retried in this same page.
        const newest = newestNotices(found, retired).filter((n) => n.kind !== "error" || !n.closed || before.has(n.key));
        await turns.quoteReplies(tx, newest, before);
        const latest = await this.#told(tx, turns, newest, before, main);
        if (!latest.length) return undefined;
        const keys = latest.map((n) => n.key);
        const deployed = await recipients(tx, keys);
        const targets = await pushTargets(tx);
        const routing = { targets, info, presence: this.presence, now: this.deps.clock.now().getTime() };
        const changes = latest.flatMap((notice) => {
          const change = planDelivery(notice, before.get(notice.key), deployed.get(notice.key) ?? [], routing);
          return change ? [change] : [];
        });
        await this.#save(tx, changes);
        return { changes, info };
      });
      if (page) this.#publish(page.changes, page.info);
    });
  }

  /** Leaves out the ends that are somebody else's to read. One that never will be told is not looked at again. */
  async #told(tx: SqlRunner, turns: PageTurns, latest: readonly Notice[], before: ReadonlyMap<string, Notice>, main: boolean): Promise<Notice[]> {
    const tellings = await turns.tellings(
      tx,
      latest.filter((n) => n.kind === "done" && !before.has(n.key)),
      main,
    );
    const silent = [...tellings].filter(([, telling]) => !telling.ring);
    await retire(
      tx,
      turns.at.session,
      silent.filter(([, { starter }]) => starter === "task" || (starter === "session" && !main)).map(([key]) => key),
    );
    return latest.filter((n) => tellings.get(n.key)?.ring !== false);
  }

  async #save(tx: SqlRunner, changes: NoticeDelivery[]) {
    if (!changes.length) return;
    const { clock, newId } = this.deps;
    const now = clock.now();
    await writeNotices(
      tx,
      changes.map((c) => c.notice),
      now,
    );
    await writeRecipients(tx, changes, now);
    await rememberOccurrences(tx, changes);
    await cancelSends(tx, changes);
    await enqueue(tx, changes, now, newId);
  }

  #publish(changes: NoticeDelivery[], info: SessionInfo) {
    for (const { notice: n, clients } of changes) {
      for (const r of clients) {
        if (r.mobile) continue;
        if (n.closed) this.#streams.send(r.client, "withdrawn", { ids: [n.id] });
        else this.#streams.send(r.client, "posted", posted(n, info, r));
      }
    }
    if (changes.length) this.deps.wake();
  }

  async escalate(job: JobRow): Promise<JobOutcome> {
    const { key, client } = jobTarget(job);
    const { db, domain, clock, newId } = this.deps;
    return this.#serial(() =>
      db.transaction(async (tx) => {
        const n = (await noticesByKey(tx, domain, [key])).get(key);
        if (!n || n.closed || this.presence.viewing(n.session)) return DONE;
        const now = clock.now();
        const current = await getJobByKey(tx, "push_escalate", key);
        if (!current || current.id !== job.id) return DONE;
        const due = new Date(current.run_at);
        if (due > now) return { kind: "again", at: due };
        const assigned = (await recipients(tx, [key])).get(key) ?? [];
        if (!assigned.some((r) => r.client === client && !r.mobile)) return DONE;
        const selected = (await pushTargets(tx)).filter((t) => t.platform === "ios" && t.prefs[n.kind] && !assigned.some((r) => r.client === t.id)).map(address);
        const changes = [{ notice: n, clients: selected }];
        await writeRecipients(tx, changes, now);
        await enqueue(tx, changes, now, newId);
        if (selected.length) this.deps.wake();
        return DONE;
      }),
    );
  }

  async deliver(job: JobRow): Promise<JobOutcome> {
    const on = jobTarget(job);
    const { db } = this.deps;
    const planned = await this.#serial(() => db.transaction((tx) => this.#mobileDelivery(tx, on, job.kind === "push_withdraw")));
    if (!planned) return DONE;
    const { registration, delivery, provider } = planned;
    const result = await provider.send(registration, delivery).catch(async (error) => {
      if (error instanceof ApnsRejected && !planned.wasAttempted && job.kind === "push_send") {
        await this.#serial(() =>
          db.query("update notification_deliveries set attempted_id=$4 where notification_key=$1 and client_id=$2 and attempted_id=$3", [on.key, on.client, on.id, planned.lastAttempt]),
        );
      }
      throw error;
    });
    if (result.invalid && (result.timestamp === undefined || result.timestamp >= registration.at)) {
      await db.query("delete from push_registrations where client_id=$1 and generation=$2", [on.client, registration.generation]);
    }
    return DONE;
  }

  async #mobileDelivery(tx: SqlRunner, on: ReturnType<typeof jobTarget>, withdraw: boolean) {
    const { box, domain, clock } = this.deps;
    const n = (await noticesByKey(tx, domain, [on.key])).get(on.key);
    if (!n || n.closed !== withdraw || n.id !== on.id) return undefined;
    const recipient = ((await recipients(tx, [n.key], on.client)).get(n.key) ?? [])[0];
    if (!recipient) return undefined;
    const registration = await pushRegistration(tx, box, on.client);
    if (!registration || (!withdraw && (!registration.prefs[n.kind] || this.presence.viewing(n.session)))) return undefined;
    const info = await noticeInfo(tx, n);
    if (!info) return undefined;
    const provider = this.deps.mobile;
    if (!provider) throw new ApnsUnconfigured();
    const wasAttempted = recipient.attempted === n.id;
    const message = mobileMessage(n, recipient, registration.key_id, withdraw);
    if (!withdraw) await tx.query("update notification_deliveries set attempted_id=$3,updated_at=$4 where notification_key=$1 and client_id=$2", [n.key, on.client, n.id, clock.now().toISOString()]);
    return {
      registration,
      provider,
      wasAttempted,
      lastAttempt: recipient.attempted,
      delivery: {
        message,
        body: { title: info.title, device: info.device, agent: info.agent, interaction_kind: n.interaction_kind, background: n.background, task: n.task, event: n.event, preview: n.preview },
        sound: registration.prefs.sound,
      },
    };
  }

  async cleanup(): Promise<JobOutcome> {
    const { db, clock } = this.deps;
    const now = clock.now();
    const deleted = await this.#serial(() =>
      db.query(
        `with removed as (delete from notifications where key in (select key from notifications where withdrawn_at<$1 order by withdrawn_at,key limit $2) returning key,session_id) insert into notification_receipts(key,session_id) select key,session_id from removed on conflict do nothing`,
        [retentionCutoff(now).toISOString(), CLEANUP_BATCH],
      ),
    );
    return { kind: "again", at: new Date(now.getTime() + (deleted.count >= CLEANUP_BATCH ? 0 : CLEANUP_INTERVAL_MS)) };
  }
}
