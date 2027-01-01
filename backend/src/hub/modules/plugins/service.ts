// The plugins of the domain while the hub runs: one process per account, their events stored, their sign-ins and calls
// (docs/architecture/plugins.md). Rows say what should run; this makes it so.
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";
import * as z from "zod";

import { type PluginAccount, type PluginEventInput, PluginEventInputSchema } from "../../../ops/index.js";
import type { SpawnChild } from "../../../platform/child.js";
import type { Scheduler } from "../../../platform/clock.js";
import type { SecretBox } from "../../../platform/crypto.js";
import { PLUGIN_PROTOCOL_VERSION } from "../../../shared/constants.js";
import type { Logger } from "../../../shared/log.js";
import { bindLegacy, identities, removeHistory } from "../../db/repos/plugin-accounts.js";
import type { FrozenCall } from "../../db/repos/plugin-approvals.js";
import { removeEventGroups } from "../../db/repos/plugin-inbox.js";
import {
  accountRows,
  addSlot,
  changePlugin,
  dataKey,
  deletePlugin,
  deleteSlot,
  findPlugin,
  iconsInUse,
  insertPlugin,
  installation,
  listPlugins,
  lockPlugin,
  type NewPlugin,
  type PluginChange,
  type PluginRow,
  type PrivatePluginRow,
  pluginFolders,
  pluginsToRun,
  runtime,
} from "../../db/repos/plugins.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { type EventPorts, PluginEvents } from "./events.js";
import type { PluginFiles } from "./files.js";
import type { Unpacked } from "./libraries.js";
import { PluginLog } from "./log.js";
import { Logins } from "./login.js";
import { RPC_ERROR, type RpcAnswer, type RpcReply } from "./rpc.js";
import { PluginRunner, type RunSpec, type Started } from "./runner.js";
import { canWork, type PluginLive, pluginState } from "./view.js";

export interface PluginsDeps extends EventPorts {
  readonly scheduler: Scheduler;
  readonly secretBox: SecretBox;
  readonly files: PluginFiles;
  readonly spawn: SpawnChild;
  readonly log: Logger;
  /** Tells the clients: these plugins changed, or are gone. */
  readonly changed: (plugins: readonly string[]) => void;
}

interface Entry {
  readonly runner: PluginRunner;
  readonly log: PluginLog;
}

const DONE: RpcAnswer = { ok: true, result: {} };
const Secrets = z.record(z.string(), z.string());
type Secrets = z.infer<typeof Secrets>;

import { PluginCatalog, Recent } from "./catalog.js";

export class Plugins extends PluginCatalog {
  readonly #deps: PluginsDeps;
  readonly #owners = new Map<string, string>();
  readonly #entries = new Map<string, Entry>();
  /** Installing, upgrading, changing and removing one plugin happen one after the other. */
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly logins: Logins;
  readonly events: PluginEvents;
  #stopped = false;

  constructor(deps: PluginsDeps) {
    super(deps);
    this.#deps = deps;
    this.events = new PluginEvents(deps);
    this.logins = new Logins({
      newId: deps.newId,
      call: (plugin, method, params, timeoutMs) => this.call(plugin, method, params, timeoutMs),
      cancelled: (plugin) => this.#entries.get(plugin)?.runner.notify("login/cancel", {}),
      changed: (plugin) => this.#changed(plugin),
      signedIn: (plugin, account, secrets) => this.#signedIn(plugin, account, secrets),
    });
  }

  /** Starts every enabled plugin, without waiting for any of them. */
  async start(): Promise<void> {
    const { db, files } = this.#deps;
    // Always derive from the original so the same installation follows changes to the framing rules.
    let after: string | undefined;
    for (;;) {
      const rows = await listPlugins(db, after, 64);
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        if (row.account)
          await db.transaction(async (tx) => {
            const root = await lockPlugin(tx, row.id);
            if (root) await bindLegacy(tx, root);
          });
        if (!row.manifest.icon) continue;
        const icon = await files.rebuildIcon(row.folder, row.manifest.icon, row.manifest.icon_ground);
        if (icon !== row.icon) await changePlugin(db, row.id, { icon }, this.#deps.clock.now(), false);
      }
    }
    await files.prune(new Set(await pluginFolders(db)), new Set(await iconsInUse(db)));
    for (const { id } of await pluginsToRun(db)) this.#quietly(id, this.restart(id));
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all([...this.#entries.values()].map((entry) => entry.runner.stop()));
    await Promise.allSettled(this.#turns.values());
  }

  live(id: string): PluginLive | undefined {
    const runner = this.#entries.get(id)?.runner;
    return runner && { phase: runner.phase, failure: runner.failure, problem: runner.problem, login: this.logins.view(id) };
  }

  logs(id: string): PluginLog["lines"] {
    return this.#entries.get(id)?.log.lines ?? [];
  }

  call(id: string, method: string, params: JsonObject, timeoutMs?: number): Promise<RpcReply> {
    const runner = this.#entries.get(id)?.runner;
    if (runner === undefined) return Promise.resolve({ ok: false, reason: "closed", message: "the plugin is not running" });
    return runner.call(method, params, timeoutMs);
  }

  /** A file check or caller lookup may have outlived the account. Pin the
   * runner at dispatch, then release its queue while the RPC is in flight. */
  async dispatch(row: PluginRow, method: string, params: JsonObject, timeout: number): Promise<RpcReply> {
    const started = await this.#inTurn(row.id, async () => {
      const live = await runtime(this.#deps.db, row.id);
      if (!live || live.folder !== row.folder || live.account?.id !== row.account?.id || pluginState(live, this.live(row.id)) !== "running") return;
      return { reply: this.call(row.id, method, params, timeout) };
    });
    return started?.reply ?? { ok: false, reason: "refused", message: "The plugin or the signed-in account changed." };
  }

  /** Recheck and dispatch in the same queue as account changes, removal and upgrades. */
  confirmed(call: FrozenCall, timeout: number): Promise<RpcReply> {
    const id = call.runtime ?? call.plugin;
    return this.#inTurn(id, async () => {
      const failed = (message: string): RpcReply => ({ ok: false, reason: "refused", message });
      const row = await runtime(this.#deps.db, id);
      if (!row || installation(row) !== call.plugin) return failed("The plugin was removed.");
      const state = pluginState(row, this.live(row.id));
      if (state !== "running") return failed(`The plugin cannot run (${state}).`);
      if ((row.account?.id ?? null) !== call.account) return failed("The signed-in account changed.");
      if (!row.manifest.tools.some((tool) => tool.name === call.name && tool.confirm)) return failed("The tool is no longer available for approval.");
      if (row.folder !== call.folder) return failed("The installed plugin changed.");
      const { name, arguments: args, caller } = call;
      return this.call(row.id, "tools/call", { name, arguments: args, caller: { ...caller, approved: true } }, timeout);
    });
  }

  // ------------------------------------------------------------------ changing them

  /** Installs what was unpacked and starts it; one that does not start is not kept. */
  async install(from: Unpacked, key: string, library: PluginRow["library"]): Promise<Outcome<string>> {
    const { db, files, newId, clock } = this.#deps;
    if ((await findPlugin(db, key)) !== undefined) return refuse("name_taken");
    const folder = await files.install(from.archive, from.root + from.offer.path);
    if (!folder.ok) return folder;
    const { manifest, icon } = from.offer;
    const row: NewPlugin = { id: newId(), library, key, folder: folder.value, manifest, icon: icon ?? null };
    return this.#inTurn(row.id, async () => {
      await db.transaction((tx) => insertPlugin(tx, row, clock.now()));
      const started = await (await this.#order(row.id)).started;
      if (started.ok) return ok(row.id);
      await this.#delete(row, false);
      this.#changed(row.id);
      return refuse("plugin_failed", { reason: started.reason });
    });
  }

  /** Runs another version in place of the one installed; when it does not start, the old one goes on. */
  async upgrade(row: PluginRow, from: Unpacked, library: PluginRow["library"]): Promise<Outcome<string>> {
    if (from.offer.manifest.id !== row.manifest.id) return refuse("plugin_invalid", { field: "id", reason: `it is ${from.offer.manifest.id}, not ${row.manifest.id}` });
    const { files } = this.#deps;
    const folder = await files.install(from.archive, from.root + from.offer.path);
    if (!folder.ok) return folder;
    const { manifest, icon } = from.offer;
    return this.#inTurn(row.id, async () => {
      const before = await this.#change(row.id, { folder: folder.value, manifest, icon: icon ?? null, library });
      if (before === undefined) {
        await files.remove(folder.value);
        return refuse("not_found");
      }
      const slots = await accountRows(this.#deps.db, [row.id]);
      const startSlots = () => Promise.all(slots.map((slot) => this.#inTurn(slot.id, async () => (await this.#order(slot.id)).started)));
      const primary = await (await this.#order(row.id)).started;
      const started = primary.ok ? ((await startSlots()).find((result) => !result.ok) ?? primary) : primary;
      if (started.ok) {
        await files.remove(before.folder);
        return ok(row.id);
      }
      await this.#change(row.id, { folder: before.folder, manifest: before.manifest, icon: before.icon, library: before.library });
      await (await this.#order(row.id)).started;
      if (primary.ok) await startSlots();
      await files.remove(folder.value);
      return refuse("plugin_failed", { reason: started.reason });
    });
  }

  /** Changes the row and runs the plugin as it says now. The new process is not waited for. */
  async apply(id: string, change: PluginChange, version?: number): Promise<"ok" | "gone" | "stale"> {
    return this.#inTurn(id, async () => {
      const before = await this.#change(id, change, version);
      if (before === undefined) return "gone";
      if (before === "stale") return "stale";
      this.logins.drop(id);
      await this.#rerun(id);
      return "ok";
    });
  }

  async restart(id: string): Promise<void> {
    await this.#inTurn(id, () => this.#rerun(id));
  }

  async remove(row: PluginRow, withData: boolean): Promise<void> {
    await this.#inTurn(row.id, async () => {
      for (const slot of await accountRows(this.#deps.db, [row.id])) await this.#inTurn(slot.id, () => this.#dropSlot(slot, withData));
      await this.#delete(row, withData);
    });
  }

  /** An unfinished additional sign-in has no identity and never appears in the list. */
  async begin(root: PluginRow) {
    const { db, clock, newId } = this.#deps;
    return this.#inTurn(root.id, async () => {
      const id = await db.transaction(async (tx) => {
        const current = await lockPlugin(tx, root.id);
        if (!current?.manifest.login) return;
        if (!current.account) return current.id;
        const pending = (await accountRows(tx, [root.id])).find((s) => !s.account);
        return pending?.id ?? addSlot(tx, root.id, newId(), clock.now());
      });
      if (!id) return;
      if (this.live(id)?.phase !== "ready" && !(await (await this.#order(id)).started).ok) return;
      return id;
    });
  }

  async loginSlot(root: PluginRow, login: string) {
    const rows = [root, ...(await accountRows(this.#deps.db, [root.id]))];
    return rows.find((s) => this.logins.view(s.id)?.id === login);
  }

  async removeAccount(root: PluginRow, row: PluginRow, withData: boolean) {
    return this.#inTurn(row.id, async () => {
      const latest = await runtime(this.#deps.db, row.id);
      if (!latest?.account || latest.account.id !== row.account?.id) return;
      await this.#dropSlot(row, withData);
      if (!row.installation && !withData) await this.#deps.files.retireData(dataKey(row));
      const { db, clock } = this.#deps;
      const ids = await db.transaction(async (tx) => {
        const current = await lockPlugin(tx, root.id);
        if (!current) return [];
        const ids = await removeHistory(tx, current, row, clock.now());
        if (row.installation) {
          await deleteSlot(tx, row.id);
          await changePlugin(tx, root.id, {}, clock.now());
        } else await changePlugin(tx, root.id, { account: null, settings: {}, sealed: null, login_expired: false, enabled: true, cursor: null }, clock.now());
        return ids;
      });
      if (ids.length) await this.#deps.eventInbox?.changed(ids);
      if (!row.installation) await this.#rerun(row.id);
      this.#changed(root.id);
    });
  }
  async #dropSlot(row: PluginRow, withData: boolean) {
    this.logins.drop(row.id);
    await this.#entries.get(row.id)?.runner.stop();
    this.#entries.delete(row.id);
    this.#owners.delete(row.id);
    await this.#deps.files.closeData(dataKey(row), withData);
  }

  async #delete({ id, key, folder }: Pick<PluginRow, "id" | "key" | "folder">, withData: boolean): Promise<void> {
    const entry = this.#entries.get(id);
    this.logins.drop(id);
    await entry?.runner.stop();
    this.#entries.delete(id);
    const ids = await this.#deps.db.transaction(async (tx) => {
      await lockPlugin(tx, id);
      await deletePlugin(tx, id);
      return removeEventGroups(tx, id, this.#deps.clock.now());
    });
    if (ids.length) await this.#deps.eventInbox?.changed(ids);
    await this.#deps.files.remove(folder);
    await this.#deps.files.closeData(key, withData);
  }

  async #change(id: string, change: PluginChange): Promise<PrivatePluginRow | undefined>;
  async #change(id: string, change: PluginChange, version: number | undefined): Promise<PrivatePluginRow | "stale" | undefined>;
  async #change(id: string, change: PluginChange, version?: number): Promise<PrivatePluginRow | "stale" | undefined> {
    return this.#deps.db.transaction(async (tx) => {
      const row = await lockPlugin(tx, id);
      if (row === undefined) return undefined;
      if (version !== undefined && row.version !== version) return "stale";
      await changePlugin(tx, id, change, this.#deps.clock.now());
      return row;
    });
  }

  #inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.#turns.get(id) ?? Promise.resolve()).then(work, work);
    const settled = turn
      .catch(() => undefined)
      .finally(() => {
        if (this.#turns.get(id) === settled) this.#turns.delete(id);
      });
    this.#turns.set(id, settled);
    return turn;
  }

  // ------------------------------------------------------------------ running them

  /**
   * Has the plugin run as its row says now. Only in its turn: this resolves once the runner has the order, so orders
   * come in the order of the turns and a removal is always the last one. `started` tells how it went.
   */
  async #order(id: string): Promise<{ readonly started: Promise<Started> }> {
    const row = await this.#deps.db.transaction((tx) => lockPlugin(tx, id));
    if (row === undefined) return { started: Promise.resolve({ ok: false, reason: "the plugin was removed" }) };
    if (row.installation) {
      this.#owners.set(id, row.installation);
      const root = await findPlugin(this.#deps.db, row.installation);
      if (row.account && root?.account?.id === row.account.id) return { started: this.#halt(id) };
    }
    if (row.enabled) await this.#deps.files.openData(dataKey(row));
    return { started: row.enabled ? this.#run(row) : this.#halt(id) };
  }

  /** The same, without waiting for the new process: what becomes of it shows in the plugin's state. */
  async #rerun(id: string): Promise<void> {
    const { started } = await this.#order(id);
    this.#quietly(id, started);
  }

  async #halt(id: string): Promise<Started> {
    await this.#entries.get(id)?.runner.stop();
    this.#changed(id);
    return { ok: true };
  }

  /** Gives the runner the order before it first waits for anything. */
  async #run(row: PrivatePluginRow): Promise<Started> {
    if (this.#stopped) return { ok: false, reason: "the hub is stopping" };
    const secrets = this.#open(row);
    const entry = this.#entry(row.id);
    entry.log.hide(Object.values(secrets));
    return entry.runner.start(this.#spec(row, secrets));
  }

  #open(row: PrivatePluginRow): Secrets {
    const text = row.sealed && this.#deps.secretBox.open(row.id, row.sealed);
    return text === undefined ? {} : Secrets.parse(JSON.parse(text));
  }

  #spec(row: PrivatePluginRow, secrets: Secrets): RunSpec {
    return {
      child: this.#deps.files.child(row.folder, row.manifest),
      initialize: {
        protocol: PLUGIN_PROTOCOL_VERSION,
        key: row.key,
        account: row.account ? { id: row.account.id, name: row.account.name } : null,
        secrets,
        settings: row.settings,
        data_dir: this.#deps.files.dataOf(dataKey(row)),
      },
      ...(canWork(row) && row.manifest.events.length > 0 && { events: { cursor: row.cursor } }),
    };
  }

  #entry(id: string): Entry {
    const known = this.#entries.get(id);
    if (known !== undefined) return known;
    const { spawn, scheduler, clock } = this.#deps;
    const log = new PluginLog(() => clock.now());
    const events = {
      request: (method: string, params: JsonObject) => this.#request(id, method, params),
      notification: (method: string, params: JsonObject) => this.#notification(id, method, params),
      changed: () => this.#changed(id),
    };
    const entry = { log, runner: new PluginRunner({ spawn, scheduler, log, events }) };
    this.#entries.set(id, entry);
    return entry;
  }

  #changed(id: string): void {
    if (!this.#stopped) this.#deps.changed([this.#owners.get(id) ?? id]);
  }

  /** The runner tells a failed start by itself; what is left is a failure of the hub. */
  #quietly(id: string, work: Promise<unknown>): void {
    work.catch((error: unknown) => this.#deps.log.error("plugin_start_failed", { plugin: id, error: error instanceof Error ? error.message : String(error) }));
  }

  // ------------------------------------------------------------------ what they send

  async #request(id: string, method: string, params: JsonObject): Promise<RpcAnswer> {
    if (method === "events/batch") {
      const batch = Recent.safeParse(params);
      if (!batch.success || !batch.data.events.length) return { ok: false, code: RPC_ERROR.invalidParams, message: "events: expected a nonempty page of valid events" };
      return (await this.events.batch(id, batch.data.events)) ? DONE : { ok: false, code: RPC_ERROR.invalidParams, message: "events: unrecognized event type" };
    }
    if (method === "event") return this.#event(id, params);
    if (method === "secrets/update") return this.#secrets(id, params.secrets);
    return { ok: false, code: RPC_ERROR.methodNotFound, message: `Cove has no ${method}` };
  }

  #notification(id: string, method: string, params: JsonObject): void {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    if (method === "problem") entry.runner.problem = typeof params.message === "string" && params.message.trim() !== "" ? entry.log.mask(params.message) : undefined;
    else if (method === "login/expired") this.#quietly(id, this.#expired(id));
  }

  async #event(id: string, params: JsonObject): Promise<RpcAnswer> {
    const parsed = PluginEventInputSchema.safeParse(params);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, code: RPC_ERROR.invalidParams, message: `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}` };
    }
    const kept = await this.keep(id, parsed.data, false);
    if (kept === undefined) return { ok: false, code: RPC_ERROR.invalidParams, message: `type: the manifest has no event ${parsed.data.type}` };
    return DONE;
  }

  /** Stores an event together with where to go on from. `undefined` for a type the plugin does not have, `null` for one it sent before. */
  keep(id: string, event: PluginEventInput, test: boolean) {
    return this.events.keep(id, event, test);
  }

  async #secrets(id: string, given: JsonValue | undefined): Promise<RpcAnswer> {
    const secrets = Secrets.safeParse(given);
    if (!secrets.success) return { ok: false, code: RPC_ERROR.invalidParams, message: "secrets: an object of strings" };
    const { db, secretBox, clock } = this.#deps;
    await db.transaction((tx) => changePlugin(tx, id, { sealed: secretBox.seal(id, JSON.stringify(secrets.data)) }, clock.now(), false));
    this.#entries.get(id)?.log.hide(Object.values(secrets.data));
    return DONE;
  }

  async #expired(id: string): Promise<void> {
    await this.#deps.db.transaction((tx) => changePlugin(tx, id, { login_expired: true }, this.#deps.clock.now(), false));
    this.#changed(id);
  }

  async #signedIn(id: string, account: PluginAccount, secrets: Record<string, string>): Promise<boolean> {
    const { db, secretBox, clock } = this.#deps;
    return this.#inTurn(id, async () => {
      const kept = await db.transaction(async (tx) => {
        const row = await lockPlugin(tx, id);
        if (row === undefined || (row.account !== null && row.account.id !== account.id)) return false;
        const root = await lockPlugin(tx, installation(row));
        if (!root || (await identities(tx, root)).some((s) => s.id !== id && s.account?.id === account.id)) return false;
        if (row.installation && !row.account) {
          await bindLegacy(tx, root);
          await changePlugin(tx, root.id, {}, clock.now());
        }
        await changePlugin(tx, id, { account: { id: account.id, name: account.name }, sealed: secretBox.seal(id, JSON.stringify(secrets)), login_expired: false }, clock.now());
        return true;
      });
      if (kept) await this.#rerun(id);
      return kept;
    });
  }
}
