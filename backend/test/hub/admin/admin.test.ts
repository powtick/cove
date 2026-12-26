// `cove hub setup`, the hub's side: the domain, the hub's device, the first pairing link and the node join token,
// on a real Postgres (PGlite by default). One domain, one user: setup takes no username or password.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type SetupDeps, type SetupRequest, setupDomain } from "../../../src/hub/admin/setup.js";
import { authenticateClient } from "../../../src/hub/auth/authenticate.js";
import { AddressLimiter } from "../../../src/hub/auth/limiter.js";
import { pair } from "../../../src/hub/auth/pairing.js";
import { decodeRecoveryKey } from "../../../src/hub/backup/key-bundle.js";
import { hubDevice } from "../../../src/hub/db/repos/devices.js";
import { readSettings } from "../../../src/hub/db/repos/settings.js";
import { enrollNode } from "../../../src/hub/nodes/enroll.js";
import { parseConnectLink } from "../../../src/ops/index.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import type { Clock } from "../../../src/shared/clock.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";

const FP = `${"C".repeat(43)}=`;
const nowMs = Date.parse("2026-12-07T09:00:00.000Z");
const clock: Clock = { now: () => new Date(nowMs) };
let harness: TestDatabase;
let db: SqlDatabase;
let counter = 0;
let keyFile: Uint8Array | undefined;
const newId = () => `id-${String(++counter).padStart(6, "0")}`;
const randomBytes = (n: number) => new Uint8Array(n).fill(++counter % 256);
const hub = { id: "hub-1", addrs: ["192.168.1.5:47600"], fingerprint: FP };

const setupDeps = (): SetupDeps => ({
  db,
  clock,
  newId,
  randomBytes,
  hub,
  backupPath: "/data/backups",
  recoveryKeyFile: {
    read: async () => keyFile,
    write: async (bytes) => {
      keyFile = bytes;
    },
  },
});

const request = (over: Partial<SetupRequest> = {}): SetupRequest => ({
  domain_name: " Home ",
  recovery: { method: "random" },
  device: { name: "Mac mini", platform: "macos", hardware_id: "hw-mini", arch: "arm64" },
  ...over,
});

const clientInfo = {
  kind: "desktop" as const,
  app_version: "0.1.0",
  device_name: "Test PC",
  platform: "linux" as const,
  os_version: "6.0",
};

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
});

afterAll(async () => {
  await harness.close();
});

describe("setup", () => {
  test("bad input changes nothing, not even the recovery key file", async () => {
    expect(await setupDomain(setupDeps(), request({ domain_name: "  " }))).toEqual({ ok: false, error: "invalid_params" });
    expect(await setupDomain(setupDeps(), request({ domain_name: "My Company Clouds" }))).toEqual({ ok: false, error: "name_too_long" });
    expect(await setupDomain(setupDeps(), request({ recovery: { method: "passphrase", passphrase: "too short" } }))).toEqual({
      ok: false,
      error: "invalid_params",
    });
    expect(keyFile).toBeUndefined();
    expect(await readSettings(db)).toBeUndefined();
  });

  test("pairing before the domain exists is refused, not mistaken for a bad code", async () => {
    expect(
      await pair({ db, clock, newId, randomBytes, minClient: { desktop: "0.1.0", ios: "0.1.0" } }, new AddressLimiter(), {
        code: "cvt_not_a_code",
        client: clientInfo,
        address: "10.0.0.9",
      }),
    ).toEqual({ ok: false, error: "setup_not_done" });
    expect(await readSettings(db)).toBeUndefined();
  });

  test("makes the domain, the hub's device, a pairing code for the first client and a join token its node uses", async () => {
    const out = await setupDomain(setupDeps(), request());
    if (!out.ok) throw new Error(out.error);
    const done = out.value;
    expect(done).toMatchObject({ already: false, hub_id: "hub-1" });
    const link = parseConnectLink(done.link);
    if (!link.ok) throw new Error(link.reason);
    expect(link.target).toMatchObject({ hub_id: "hub-1", addrs: hub.addrs, fingerprint: FP });
    if (link.target.code === undefined) throw new Error("no pairing code in the link");
    // The random key shown once is the one in the file.
    if (keyFile === undefined || done.recovery_key === undefined) throw new Error("no recovery key");
    expect(Buffer.from(decodeRecoveryKey(keyFile).key).toString("base64url")).toBe(done.recovery_key);
    expect((await db.query("select name from domain_profiles")).rows).toEqual([{ name: "Home" }]);
    const settings = await readSettings(db);
    expect(settings).toMatchObject({ name: { value: { name: "Home" } }, recovery: { value: { method: "random" } }, backup: { value: { path: "/data/backups" } } });
    const device = await hubDevice(db);
    if (device === undefined) throw new Error("no hub device");
    expect(device).toMatchObject({ name: "Mac mini", is_hub: true, hardware_id: "hw-mini" });

    // The pairing code in the link becomes one client's long-lived credential.
    const paired = await pair({ db, clock, newId, randomBytes, minClient: { desktop: "0.1.0", ios: "0.1.0" } }, new AddressLimiter(), {
      code: link.target.code,
      client: clientInfo,
      address: "10.0.0.9",
    });
    if (!paired.ok) throw new Error(paired.error);
    expect(await authenticateClient(db, clock, paired.value.credential)).toMatchObject({ ok: true, value: { client: paired.value.client_id } });
    // One use.
    expect(
      await pair({ db, clock, newId, randomBytes, minClient: { desktop: "0.1.0", ios: "0.1.0" } }, new AddressLimiter(), {
        code: link.target.code,
        client: clientInfo,
        address: "10.0.0.9",
      }),
    ).toEqual({ ok: false, error: "code_invalid" });

    // The node on the same machine lands on the hub's device.
    if (done.join_token === undefined) throw new Error("no join token");
    const join = {
      token: done.join_token,
      node_version: "0.1.0",
      hostname: "mini",
      platform: "macos",
      arch: "arm64",
      os_version: "27.2",
      hardware_id: "hw-mini",
      install: "direct",
    } as const;
    const joined = await enrollNode({ db, clock, newId, randomBytes, limiter: new AddressLimiter(), hub }, join, "127.0.0.1");
    if (!joined.ok) throw new Error(joined.error);
    expect(joined.value.device_id).toBe(device.id);
  });

  test("again: nothing changes, no new key, no new pairing code, no token once the node is there", async () => {
    const before = keyFile;
    const out = await setupDomain(setupDeps(), request({ domain_name: "Other", recovery: { method: "passphrase", passphrase: "a passphrase long enough" } }));
    if (!out.ok) throw new Error(out.error);
    expect(out.value).toMatchObject({ already: true, hub_id: "hub-1" });
    expect(out.value.recovery_key).toBeUndefined();
    expect(out.value.join_token).toBeUndefined();
    expect(parseConnectLink(out.value.link)).toMatchObject({ ok: true, target: { hub_id: "hub-1" } });
    const link = parseConnectLink(out.value.link);
    expect(link.ok && link.target.code).toBeUndefined();
    expect(keyFile).toBe(before);
    expect((await db.query("select name from domain_profiles")).rows).toEqual([{ name: "Home" }]);
    expect((await readSettings(db))?.name.value.name).toBe("Home");
  });
});
