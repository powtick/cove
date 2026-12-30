// The repositories of B3/B5 tables on a real Postgres (PGlite by default).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { agentsOf, replaceAgents } from "../../../src/hub/db/repos/agents.js";
import { allBackups, failInterrupted, finishBackup, latestFinished, runningBackup, startBackup } from "../../../src/hub/db/repos/backups.js";
import { activeClients, getClient, insertClient, notifyPrefs, reuseClient, revokeClient, setNotifyPrefs } from "../../../src/hub/db/repos/clients.js";
import { findCredential, insertCredential, revokeClientCredentials, touchCredential } from "../../../src/hub/db/repos/credentials.js";
import { finishDevices, getDevice, insertDevice, listDevices, renameDevice, takenNames } from "../../../src/hub/db/repos/devices.js";
import { activeNodes, getNode, insertNode, reviveNode } from "../../../src/hub/db/repos/nodes.js";
import { insertSettings, readSettings, updateSetting } from "../../../src/hub/db/repos/settings.js";
import { findToken, insertToken, useToken } from "../../../src/hub/db/repos/tokens.js";
import { listWorkspaces, replaceWorkspaces, workspacesOf } from "../../../src/hub/db/repos/workspaces.js";
import { initialSettings } from "../../../src/hub/domain/settings.js";
import { SQL_STATE, type SqlDatabase, sqlStateOf } from "../../../src/platform/db.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";

const NOW = new Date("2026-12-07T03:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const hash = (n: number) => new Uint8Array(32).fill(n);

let harness: TestDatabase;
let db: SqlDatabase;

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
});

afterAll(async () => {
  await harness.close();
});

const mac = (id: string, name: string, over: Partial<Parameters<typeof insertDevice>[1]> = {}) => insertDevice(db, { id, name, hardware_id: null, platform: "macos", ...over }, NOW);

describe("devices", () => {
  test("names are unique ignoring case among devices in use", async () => {
    await mac("dev-a1", "Studio");
    expect(await takenNames(db, "studio")).toEqual(new Set(["studio"]));
    const clash = await mac("dev-a2", "STUDIO").catch((e: unknown) => sqlStateOf(e));
    expect(clash).toBe(SQL_STATE.uniqueViolation);
  });

  test("rename checks the version", async () => {
    await mac("dev-b1", "Laptop");
    expect(await renameDevice(db, "dev-b1", "Laptop 2", 1, NOW)).toBe("ok");
    expect(await renameDevice(db, "dev-b1", "Laptop 3", 1, NOW)).toBe("conflict");
    expect(await renameDevice(db, "dev-missing", "x", 1, NOW)).toBe("not_found");
    expect((await getDevice(db, "dev-b1"))?.version).toBe(2);
  });

  test("“Device wrap-up” removes a device with no node and no client in use, never the hub's", async () => {
    await mac("dev-c1", "Phone", { platform: "ios" });
    await mac("dev-c2", "Hub box", { is_hub: true });
    await mac("dev-c3", "With client");
    await insertClient(db, { id: "cl-c3", device_id: "dev-c3", kind: "desktop", app_version: "1.0.0" }, NOW);
    expect(await finishDevices(db, ["dev-c3", "dev-c1", "dev-c2"], later(1))).toEqual(["dev-c1"]);
    expect(await getDevice(db, "dev-c1")).toBeUndefined();
    expect(await takenNames(db, "phone")).toEqual(new Set());
  });

  test("lists devices in use a page at a time", async () => {
    const first = await listDevices(db, undefined, 2);
    const rest = await listDevices(db, first.at(-1)?.id, 200);
    const ids = [...first, ...rest].map((d) => d.id);
    expect(ids).toEqual([...ids].sort());
    expect(ids).not.toContain("dev-c1");
  });
});

describe("nodes", () => {
  test("a node comes back with its host id", async () => {
    await mac("dev-n1", "NAS");
    await insertNode(db, { device_id: "dev-n1", host_id: "host-n1", version: "1.0.0", protocol: 1, install: "direct" }, NOW);
    await db.query("update nodes set removed_at = $1 where device_id = 'dev-n1'", [NOW.toISOString()]);
    expect((await activeNodes(db, ["dev-n1"])).size).toBe(0);
    await reviveNode(db, { device_id: "dev-n1", version: "1.1.0", protocol: 1, install: "docker" }, later(1));
    expect(await getNode(db, "dev-n1")).toMatchObject({ host_id: "host-n1", version: "1.1.0", install: "docker", removed_at: null });
  });
});

describe("clients and credentials", () => {
  test("a revoked client's credential no longer signs in; signing in again revives it", async () => {
    await mac("dev-k1", "Work Mac");
    await insertClient(db, { id: "cl-k1", device_id: "dev-k1", kind: "desktop", app_version: "1.0.0" }, NOW);
    await insertCredential(db, { kind: "client", id: "cr-k1", token_hash: hash(1), client_id: "cl-k1" }, NOW);
    expect(await findCredential(db, hash(1))).toMatchObject({ id: "cr-k1", kind: "client", client_id: "cl-k1" });
    expect(await revokeClient(db, "cl-k1", "revoked", NOW)).toBe(true);
    expect(await revokeClient(db, "cl-k1", "revoked", NOW)).toBe(false);
    expect(await revokeClientCredentials(db, "cl-k1", NOW)).toBe(1);
    expect(await findCredential(db, hash(1))).toBeUndefined();
    expect((await activeClients(db, ["dev-k1"])).get("dev-k1")).toBeUndefined();
    await reuseClient(db, { id: "cl-k1", device_id: "dev-k1", app_version: "1.1.0" }, later(1));
    expect(await getClient(db, "cl-k1")).toMatchObject({ revoked_at: null, app_version: "1.1.0" });
  });

  test("notification switches default on and are written together", async () => {
    await mac("dev-p1", "Pad", { platform: "ipados" });
    await insertClient(db, { id: "cl-p1", device_id: "dev-p1", kind: "ios", app_version: "1.0.0" }, NOW);
    expect(await notifyPrefs(db, "cl-p1")).toEqual({ pending: true, done: true, error: true, sound: true });
    await setNotifyPrefs(db, "cl-p1", { pending: true, done: false, error: true, sound: false }, NOW);
    expect(await notifyPrefs(db, "cl-p1")).toEqual({ pending: true, done: false, error: true, sound: false });
  });

  test("last_used_at is written at most once a minute", async () => {
    await mac("dev-t1", "Touch");
    await insertClient(db, { id: "cl-t1", device_id: "dev-t1", kind: "desktop", app_version: "1.0.0" }, NOW);
    await insertCredential(db, { kind: "client", id: "cr-t1", token_hash: hash(2), client_id: "cl-t1" }, NOW);
    await touchCredential(db, "cr-t1", NOW, 60_000);
    await touchCredential(db, "cr-t1", later(30_000), 60_000);
    expect((await findCredential(db, hash(2)))?.last_used_at).toBe(NOW.toISOString());
    await touchCredential(db, "cr-t1", later(60_000), 60_000);
    expect((await findCredential(db, hash(2)))?.last_used_at).toBe(later(60_000).toISOString());
  });
});

describe("join tokens", () => {
  test("used once, and not after they expire", async () => {
    await insertToken(db, { id: "tok-1", kind: "node_join", secret_hash: hash(10), expires_at: later(600_000) }, NOW);
    await insertToken(db, { id: "tok-2", kind: "node_join", secret_hash: hash(11), expires_at: later(1) }, NOW);
    expect(await findToken(db, "node_join", hash(10))).toMatchObject({ id: "tok-1", state: "pending" });
    await mac("dev-j1", "Joined");
    await insertNode(db, { device_id: "dev-j1", host_id: "host-j1", version: "1.0.0", protocol: 1, install: "direct" }, NOW);
    await insertCredential(db, { kind: "node", id: "cr-j1", token_hash: hash(12), node_device_id: "dev-j1" }, NOW);
    expect(await useToken(db, "tok-1", "cr-j1", NOW)).toBe(true);
    expect(await useToken(db, "tok-1", "cr-j1", NOW)).toBe(false);
    expect(await useToken(db, "tok-2", "cr-j1", later(1))).toBe(false);
  });
});

describe("settings", () => {
  test("written once, then replaced one kind at a time by version", async () => {
    const initial = initialSettings({ name: "Home", backup_path: "/data/backups", recovery: "random" });
    await insertSettings(db, initial, NOW);
    await insertSettings(db, { ...initial, name: { name: "Other" } }, NOW);
    const read = await readSettings(db);
    expect(read?.name).toEqual({ value: { name: "Home" }, version: 1 });
    const value = { ...initial.backup, keep_daily: 3 };
    expect(await updateSetting(db, { key: "backup", value, version: 1 }, NOW)).toBe(2);
    expect(await updateSetting(db, { key: "backup", value, version: 1 }, NOW)).toBeUndefined();
    expect((await readSettings(db))?.backup).toEqual({ value, version: 2 });
    const stored = await db.query("select jsonb_typeof(value) as kind from domain_settings where key = 'backup'");
    expect(stored.rows[0]?.kind).toBe("object");
  });
});

describe("backups", () => {
  test("one at a time; the latest finished one is what the drawer shows", async () => {
    expect(await startBackup(db, { id: "bk-1", trigger: "manual", path: "/data/backups/1" }, NOW)).toBe(true);
    expect(await startBackup(db, { id: "bk-2", trigger: "auto", path: "/data/backups/2" }, NOW)).toBe(false);
    expect((await runningBackup(db))?.id).toBe("bk-1");
    await finishBackup(db, "bk-1", { ok: true, size_bytes: 2048 }, later(1));
    expect(await latestFinished(db)).toMatchObject({ id: "bk-1", state: "ok", size_bytes: 2048 });
    expect(await startBackup(db, { id: "bk-3", trigger: "auto", path: "/data/backups/3" }, later(2))).toBe(true);
    expect(await failInterrupted(db, "interrupted", later(3))).toBe(1);
    expect(await latestFinished(db)).toMatchObject({ id: "bk-3", state: "failed", error_name: "interrupted" });
    expect((await allBackups(db)).map((b) => b.id)).toEqual(["bk-3", "bk-1"]);
  });
});

describe("device agents", () => {
  test("a probe replaces the whole set", async () => {
    await mac("dev-g1", "Agents");
    const at = NOW.toISOString();
    await replaceAgents(db, "dev-g1", [{ agent: "codex", name: "Codex", installed: false, installable: true, login: { state: "unknown" }, checked_at: at }], NOW);
    const claude = { agent: "claude-code", name: "Claude Code", installed: true, installable: true, version: "2.1.0", login: { state: "required" as const, method: "subscription" }, checked_at: at };
    await replaceAgents(db, "dev-g1", [claude], NOW);
    expect((await agentsOf(db, ["dev-g1"])).get("dev-g1")).toEqual([claude]);
  });

  test("a login state this version does not know is kept as unknown", async () => {
    await mac("dev-g2", "Newer node");
    const at = NOW.toISOString();
    await replaceAgents(db, "dev-g2", [{ agent: "codex", name: "Codex", installed: true, installable: true, login: { state: "_vendor_pending" }, checked_at: at }], NOW);
    expect((await agentsOf(db, ["dev-g2"])).get("dev-g2")?.[0]?.login).toEqual({ state: "unknown" });
  });
});

describe("device workspaces", () => {
  const repo = { id: "ws-r1", device: "dev-w1", kind: "git" as const, name: "project", path: "/work/project" };
  const tree = { id: "wt-r1", path: "/work/project", branch: "main", main: true, live_sessions: 0 };
  const current = { ...repo, worktrees_dir: "/home/u/.cove/worktrees/project", worktrees: [{ ...tree, name: "project" }] };

  test("a report replaces a row kept in an older shape, which then reads", async () => {
    await mac("dev-w1", "Workspaces");
    // What an older hub kept: worktrees without the `name` this version requires.
    await db.query("insert into device_workspaces (device_id, id, data, position, created_at, updated_at) values ($1, $2, $3::text::jsonb, 0, $4, $4)", [
      "dev-w1",
      repo.id,
      JSON.stringify({ ...repo, worktrees: [tree] }),
      NOW.toISOString(),
    ]);
    await expect(workspacesOf(db, "dev-w1")).rejects.toThrow();
    expect(await db.transaction((tx) => replaceWorkspaces(tx, "dev-w1", [current], later(1)))).toEqual({ upserts: [{ ...current, position: 0 }], removes: [] });
    expect(await workspacesOf(db, "dev-w1")).toEqual([current]);
  });

  test("pages use device and reported position; a reorder updates subscribers even when project data is unchanged", async () => {
    const a = "dev-order-a";
    const b = "dev-order-b";
    await mac(a, "Order A");
    await mac(b, "Order B");
    const old = { ...current, device: a, id: "z-old" };
    const fresh = { ...current, device: a, id: "a-new" };
    const remote = { ...current, device: b, id: "b-remote" };
    await replaceWorkspaces(db, b, [remote], NOW);
    await replaceWorkspaces(db, a, [old, fresh], NOW);
    const devices = [b, a];
    expect((await listWorkspaces(db, { devices, limit: 1 })).map((w) => w.id)).toEqual([old.id]);
    expect((await listWorkspaces(db, { devices, after: { device: a, position: 0 }, limit: 2 })).map((w) => w.id)).toEqual([fresh.id, remote.id]);
    expect((await replaceWorkspaces(db, a, [fresh, old], later(1))).upserts).toEqual([
      { ...fresh, position: 0 },
      { ...old, position: 1 },
    ]);
    expect((await workspacesOf(db, a)).map((w) => w.id)).toEqual([fresh.id, old.id]);
    expect(await replaceWorkspaces(db, a, [fresh, old], later(2))).toEqual({ upserts: [], removes: [] });
  });

  test("even a home-first report leaves the first project at position zero and pages through the homes", async () => {
    const device = "dev-homes";
    await mac(device, "Homes");
    const home = { ...current, device, id: "first-home", home_topic: "t" };
    const project = { ...current, device, id: "project" };
    const second = { ...current, device, id: "second-home", home_topic: "u" };
    expect((await replaceWorkspaces(db, device, [home, project, second], NOW)).upserts).toEqual([{ ...project, position: 0 }, home, second]);
    const devices = [device];
    const page = await listWorkspaces(db, { devices, limit: 2 });
    expect(page.map((w) => w.id)).toEqual([project.id, home.id]);
    expect((await listWorkspaces(db, { devices, after: { device, position: page[1]!.position }, limit: 2 })).map((w) => w.id)).toEqual([second.id]);
  });

  test("the same report changes nothing; a report without a workspace removes it", async () => {
    await mac("dev-w2", "Workspaces again");
    const mine = { ...current, device: "dev-w2" };
    const other = { ...mine, id: "ws-r2", kind: "dir" as const, worktrees: [] };
    expect(await replaceWorkspaces(db, "dev-w2", [mine, other], NOW)).toEqual({
      upserts: [
        { ...mine, position: 0 },
        { ...other, position: 1 },
      ],
      removes: [],
    });
    expect(await replaceWorkspaces(db, "dev-w2", [mine, other], later(1))).toEqual({ upserts: [], removes: [] });
    expect(await replaceWorkspaces(db, "dev-w2", [other], later(2))).toEqual({ upserts: [{ ...other, position: 0 }], removes: [mine.id] });
    expect(await replaceWorkspaces(db, "dev-w2", [], later(3))).toEqual({ upserts: [], removes: [other.id] });
    expect(await workspacesOf(db, "dev-w2")).toEqual([]);
  });
});
