// Project account runtimes into one plugin, tool set and skill for each installation.
import type { JsonObject } from "@agent-bridge/protocol";
import * as z from "zod";
import { type Plugin, type PluginEvent, PluginEventInputSchema, type PluginOption, PluginOptionSchema, type PluginSkill, type PluginToolEntry } from "../../../ops/index.js";
import { sha256Hex } from "../../../platform/crypto.js";
import { identities } from "../../db/repos/plugin-accounts.js";
import { lastPluginEvents } from "../../db/repos/plugin-events.js";
import { accountRows, installation, librariesById, type PluginRow, pluginsById, pluginsFrom, pluginsToRun, runtime } from "../../db/repos/plugins.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { eventBlocks } from "./cards.js";
import type { RpcReply } from "./rpc.js";
import type { PluginsDeps } from "./service.js";
import { toolEntries } from "./tools.js";
import { canWork, type PluginLive, pluginView } from "./view.js";

const Options = z.object({ options: z.array(PluginOptionSchema) });
export const Recent = z.object({ events: z.array(PluginEventInputSchema) });
export abstract class PluginCatalog {
  constructor(private readonly catalog: Pick<PluginsDeps, "db" | "files" | "clock">) {}
  abstract live(id: string): PluginLive | undefined;
  abstract call(id: string, method: string, params: JsonObject, timeoutMs?: number): Promise<RpcReply>;
  async views(ids: readonly string[]): Promise<Plugin[]> {
    return this.viewsOf(await pluginsById(this.catalog.db, ids));
  }

  async viewsOf(rows: readonly PluginRow[]): Promise<Plugin[]> {
    const libraries = await librariesById(
      this.catalog.db,
      rows.flatMap((row) => row.library?.id ?? []),
    );
    const silent = await lastPluginEvents(
      this.catalog.db,
      rows.flatMap((row) => (row.login_expired ? [row.id] : [])),
    );
    const extra = await accountRows(
      this.catalog.db,
      rows.filter((r) => r.manifest.login).map((r) => r.id),
    );
    return rows.map((row) => {
      const plugin = pluginView(row, this.live(row.id), row.library === null ? undefined : libraries.get(row.library.id), silent.get(row.id));
      if (!row.manifest.login) return plugin;
      const slots = [row, ...extra.filter((s) => s.installation === row.id)];
      plugin.accounts = slots.flatMap((slot) => {
        const current = pluginView(slot, this.live(slot.id), undefined);
        if (!slot.account) {
          if (current.login) plugin.adding = current.login;
          return [];
        }
        const duplicate = !!slot.installation && row.account?.id === slot.account.id;
        return [
          { ...slot.account, slot: slot.id, version: slot.version, state: duplicate ? "failed" : current.state, problem: duplicate ? "duplicate_account" : current.problem, login: current.login },
        ];
      });
      const members = plugin.accounts.filter((a) => a.problem !== "duplicate_account");
      const active = members.find((a) => a.state === "running") ?? members.find((a) => a.state !== "disabled") ?? members[0];
      if (active) {
        plugin.state = active.state;
        plugin.problem = active.problem;
        if (active.state !== "login_expired") delete plugin.last_event_at;
      }
      return plugin;
    });
  }

  /**
   * The tools of every plugin that is on, signed in and set up; `revision` changes when any of them does. One that is
   * just starting again keeps its tools: a call says why it cannot answer, and the agent's list stays as it is.
   */
  async tools(): Promise<{ readonly revision: string; readonly tools: PluginToolEntry[] }> {
    const db = this.catalog.db;
    const roots = await pluginsById(db, [...new Set((await pluginsToRun(db)).filter(canWork).map(installation))]);
    const tools: PluginToolEntry[] = [];
    for (const root of roots) tools.push(...toolEntries(root, root.manifest.login ? await identities(db, root) : []));
    return { revision: sha256Hex(JSON.stringify(tools)), tools };
  }

  fromLibrary(library: string): Promise<string[]> {
    return pluginsFrom(this.catalog.db, library);
  }

  /** The choices of a setting; none when the plugin has no say in it. */
  async options(id: string, key: string): Promise<Outcome<{ readonly result: { options: PluginOption[] } }>> {
    const reply = await this.call(id, "config/options", { key });
    if (reply.ok) return ok({ result: Options.safeParse(reply.result).data ?? { options: [] } });
    if (reply.reason === "timeout") return refuse("plugin_timeout");
    return reply.reason === "closed" ? refuse("plugin_not_running", { reason: "stopped" }) : ok({ result: { options: [] } });
  }

  /** The service's latest events, read and not kept. */
  async recent(id: string): Promise<Outcome<{ readonly result: { events: PluginEvent[] } }>> {
    const reply = await this.call(id, "events/recent", {});
    if (!reply.ok && reply.reason === "timeout") return refuse("plugin_timeout");
    const row = await runtime(this.catalog.db, id);
    if (!row) return refuse("not_found");
    const receivedAt = this.catalog.clock.now().toISOString();
    const events = (reply.ok ? (Recent.safeParse(reply.result).data?.events ?? []) : []).map(({ cursor: _, blocks, ...event }) => ({
      ...event,
      blocks: eventBlocks(blocks),
      plugin: installation(row),
      ...(row.account && { account: row.account }),
      received_at: receivedAt,
    }));
    return ok({ result: { events } });
  }

  /**
   * What a session starts with: the tool server when some enabled plugin has a tool, if only once it is signed in to,
   * and the skills of those that can work now.
   */
  async launchParams(): Promise<{ readonly tools?: true; readonly skills: PluginSkill[] }> {
    const rows = await pluginsToRun(this.catalog.db);
    const skills = await Promise.all(
      [...new Map(rows.filter(canWork).map((row) => [installation(row), row])).values()].map(async ({ key, folder, manifest }) => {
        const text = manifest.skill === undefined ? undefined : await this.catalog.files.skill(folder, manifest.skill);
        return text === undefined ? [] : [{ plugin: key, text }];
      }),
    );
    return { ...(rows.some((row) => row.manifest.tools.length > 0) && { tools: true }), skills: skills.flat() };
  }
}
