// What changed, pushed to whoever watches it (docs/architecture/api.md §4.1, §4.2): every connection sees every
// device, the domain and every session. A connection's own device and client are marked on the way out
// (`personalize`); everything else is one change for all.
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

import { type CoveSession, opMethod, type Plugin, type PluginEvent } from "../../ops/index.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Resources } from "../../shared/schemas/device.js";
import type { CoveWorkspace } from "../../shared/schemas/workspace.js";
import { entryViews } from "../db/repos/inbox.js";
import { sessionLookup } from "../db/repos/sessions.js";
import { runsById } from "../db/repos/task-runs.js";
import { tasksById } from "../db/repos/tasks.js";
import { topicsById } from "../db/repos/topics.js";
import { homeWorkspaces } from "../db/repos/workspaces.js";
import { type Effects, type HandlerDeps, jsonObject } from "../handlers/context.js";
import { sessionViews } from "../handlers/sessions.js";
import { devicesChange, domainChange, resourcesChange } from "../handlers/topics.js";
import { isListed } from "../modules/inbox/service.js";
import { runView, taskViews } from "../schedules/view.js";
import { providersById } from "../services/repo.js";
import { topicViews } from "../topics/view.js";
import type { Change, Numbered } from "../watch/log.js";
import type { PeerEvents } from "../watch/peer-events.js";
import type { Watchers } from "../watch/watchers.js";
import type { Connection } from "./connection.js";
import { notifyFrame } from "./frames.js";

/** Private to the issuing client, never part of the domain-wide device change log. */
export function publishCodeUsed(connections: Iterable<Connection>, { client, params }: NonNullable<Effects["code_used"]>) {
  const frame = notifyFrame(opMethod("code/used"), params);
  for (const connection of connections) {
    const principal = connection.info.principal;
    if (connection.stage === "ready" && principal.kind === "client" && principal.client === client) connection.push(frame);
  }
}

export class Publisher {
  readonly #deps: HandlerDeps;
  readonly #watchers: Watchers;
  /** What each session in a topic counted as when it was last pushed: a topic is pushed when its counts change. */
  readonly #counted = new Map<string, string>();
  /** The domain update being read and sent; the next one waits for it. */
  #domainSent: Promise<unknown> = Promise.resolve();

  constructor(
    deps: HandlerDeps,
    watchers: Watchers,
    private readonly peerEvents: PeerEvents,
    /** The plugins that are left of these; absent while the module is off. */
    private readonly pluginViews?: (ids: readonly string[]) => Promise<Plugin[]>,
  ) {
    this.#deps = deps;
    this.#watchers = watchers;
  }

  get #db(): SqlDatabase {
    return this.#deps.db;
  }

  /** Pushes what a handler reported as changed. Closing connections is the gateway's. */
  async effects(effects: Effects | undefined): Promise<void> {
    if (effects === undefined) return;
    if (effects.devices !== undefined && effects.devices.length > 0) await this.devices(effects.devices);
    if (effects.services !== undefined) await this.services(effects.services);
    if (effects.domain === true) await this.domain();
    if (effects.sessions !== undefined) await this.sessions(effects.sessions);
    if (effects.topics !== undefined) await this.topics(effects.topics);
    if (effects.homeNames) {
      const upserts = await homeWorkspaces(this.#db, effects.homeNames);
      if (upserts.length) this.#watchers.publish({ topic: "worktrees", upserts: upserts.map(jsonObject) });
    }
    if (effects.tasks !== undefined) await this.tasks(effects.tasks);
    if (effects.task_runs !== undefined) await this.taskRuns(effects.task_runs);
    if (effects.plugins !== undefined) await this.plugins(effects.plugins);
    if (effects.inbox !== undefined) await this.inbox(effects.inbox);
  }

  /** Devices, one that is gone from the list being a remove. */
  async devices(ids: readonly string[]): Promise<void> {
    this.#watchers.publish(await devicesChange(this.#deps, ids));
  }

  async services(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const services = await providersById(this.#db, ids);
    const removes = [...new Set(ids)].filter((id) => !services.has(id));
    this.#watchers.publish({
      topic: "services",
      ...(services.size > 0 ? { upserts: [...services.values()].map(jsonObject) } : {}),
      ...(removes.length > 0 ? { removes } : {}),
    });
  }

  /** Scheduled tasks, one that is gone being a remove. */
  async tasks(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const views = await taskViews(this.#db, await tasksById(this.#db, ids));
    const kept = new Set(views.map((task) => task.id));
    const removes = [...new Set(ids)].filter((id) => !kept.has(id));
    this.#watchers.publish({ topic: "tasks", ...(views.length > 0 ? { upserts: views.map(jsonObject) } : {}), ...(removes.length > 0 ? { removes } : {}) });
  }

  /** Topics, one that is gone being a remove. */
  async topics(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const views = await topicViews(this.#db, await topicsById(this.#db, ids));
    const kept = new Set(views.map((topic) => topic.id));
    const removes = [...new Set(ids)].filter((id) => !kept.has(id));
    this.#watchers.publish({ topic: "session_topics", ...(views.length > 0 ? { upserts: views.map(jsonObject) } : {}), ...(removes.length > 0 ? { removes } : {}) });
  }

  /** The topic whose counts this session's change moved, if it did. */
  #moved(session: string, view: CoveSession | undefined): string | undefined {
    const { activity, startup_blocked: blocked } = view?.summary.state ?? {};
    const now = view?.topic && `${view.topic} ${view.archived_at !== undefined} ${blocked || activity === "waiting"}`;
    if (this.#counted.get(session) === now) return undefined;
    if (now) this.#counted.set(session, now);
    else this.#counted.delete(session);
    return view?.topic;
  }

  /** Runs, to whoever looks at their task. */
  async taskRuns(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const byTask = new Map<string, JsonObject[]>();
    for (const run of (await runsById(this.#db, ids)).map(runView)) byTask.set(run.task, [...(byTask.get(run.task) ?? []), jsonObject(run)]);
    for (const [key, upserts] of byTask) this.#watchers.publish({ topic: "task_runs", key, upserts });
  }

  /** Plugins, one that is gone being a remove. */
  async plugins(ids: readonly string[]): Promise<void> {
    if (ids.length === 0 || this.pluginViews === undefined) return;
    const views = await this.pluginViews(ids);
    const removes = [...new Set(ids)].filter((id) => !views.some((plugin) => plugin.id === id));
    this.#watchers.publish({ topic: "plugins", ...(views.length > 0 ? { upserts: views.map(jsonObject) } : {}), ...(removes.length > 0 ? { removes } : {}) });
  }

  /** Inbox entries, one that is no longer listed being a remove. */
  async inbox(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const views = (await entryViews(this.#db, ids)).filter(isListed).map(({ view }) => view);
    const kept = new Set(views.map((entry) => entry.id));
    const removes = [...new Set(ids)].filter((id) => !kept.has(id));
    this.#watchers.publish({ topic: "inbox", ...(views.length > 0 ? { upserts: views.map(jsonObject) } : {}), ...(removes.length > 0 ? { removes } : {}) });
  }

  /** An event, to whoever looks at its plugin. */
  pluginEvents(events: readonly PluginEvent[]): void {
    const plugin = events[0]?.plugin;
    if (plugin) this.#watchers.publish({ topic: "plugin_events", key: plugin, upserts: events.map(jsonObject) });
  }

  /** One after the other: what was read first never goes out last, as a check that is over would still say it runs. */
  domain(): Promise<void> {
    const sent = this.#domainSent.then(async () => this.#watchers.publish(await domainChange(this.#deps)));
    this.#domainSent = sent.catch(() => undefined);
    return sent;
  }

  /** A session's list entry, or a remove when it no longer is one. Setup terminals are never listed, so they are never pushed. */
  async sessions(ids: readonly string[]): Promise<void> {
    for (const session of new Set(ids)) {
      const found = await sessionLookup(this.#db, session);
      if (found?.purpose === "agent_setup") continue;
      const [view] = found?.row === undefined ? [] : await sessionViews(this.#db, [found.row]);
      const pushed = view === undefined ? undefined : jsonObject(view);
      this.peerEvents.summary(session, pushed);
      this.#watchers.publish(pushed === undefined ? { topic: "sessions", removes: [session] } : { topic: "sessions", upserts: [pushed] });
      const moved = this.#moved(session, view);
      if (moved !== undefined) await this.topics([moved]);
    }
  }

  /** New samples by device; the topic does not replay, so they are only numbered, not kept. */
  async resources(samples: Readonly<Record<string, Resources>>): Promise<void> {
    this.#watchers.publish(resourcesChange(samples));
  }

  /** What a node reported about its workspaces. */
  async worktrees(device: string, upserts: readonly CoveWorkspace[], removes: readonly string[]): Promise<void> {
    if (upserts.length === 0 && removes.length === 0) return;
    const change: Change = { topic: "worktrees", ...(upserts.length > 0 ? { upserts: upserts.map(jsonObject) } : {}), ...(removes.length > 0 ? { removes: [...removes] } : {}) };
    this.#watchers.publish(change);
    const { rows } = await this.#db.query("select id from session_topics where repos @> jsonb_build_array(jsonb_build_object('device',$1::text))", [device]);
    if (rows.length) await this.topics(rows.map((row) => String(row.id)));
  }
}

/**
 * A `devices` change as one connection sees it: its own device is `local` and its own client `current`. Only these
 * two fields differ between connections.
 */
export function personalizeDevices(change: Numbered, client: string | undefined): Numbered {
  if (change.topic !== "devices" || change.upserts === undefined || client === undefined) return change;
  return { ...change, upserts: change.upserts.map((device) => markClient(device, client)) };
}

function markClient(device: JsonObject, client: string): JsonObject {
  const clients: JsonValue[] = Array.isArray(device.clients) ? device.clients : [];
  const marked = clients.map((c) => (isJsonObject(c) ? { ...c, current: c.id === client } : c));
  return { ...device, clients: marked, local: marked.some((c) => isJsonObject(c) && c.current === true) };
}
