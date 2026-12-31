// A real `HubApp` on a seeded test database, with a fixed clock, fixed ids and in-memory backups: for hub tests
// that need the whole hub but not the contract suite.

import { HubApp, type HubAppOptions } from "../../../src/hub/app.js";
import { BackupService } from "../../../src/hub/backup/service.js";
import type { HubModule } from "../../../src/ops/modules.js";
import type { MobilePush } from "../../../src/platform/apns.js";
import type { Scheduler } from "../../../src/platform/clock.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import type { Clock } from "../../../src/shared/clock.js";
import { ids, now, type Seed, standard } from "../../contract/fixtures.js";
import { HUB_VERSION, seedHub } from "../../contract/hub-fixture.js";
import { backupSources, FakeScheduler, fixtureRandom, MemoryTarget, testMasterKey, unusedAttachmentStore, unusedFsBlobStore } from "./fakes.js";

export interface TestAppOptions {
  readonly plugins?: HubAppOptions["plugins"];
  readonly update?: HubAppOptions["update"];
  readonly modules?: readonly HubModule[];
  readonly seed?: Seed;
  readonly mobilePush?: MobilePush;
  readonly wakeJobs?: () => void;
  readonly newId?: () => string;
  /** The certificate fingerprint the hub gives out. */
  readonly fingerprint?: string;
  /** A clock and timers the test moves; fixed at the fixtures' `now` otherwise. */
  readonly clock?: Clock;
  readonly scheduler?: Scheduler;
  /** Writes what the database holds besides the seed before the hub starts: what a hub that stopped left behind. */
  readonly prepare?: (db: SqlDatabase) => Promise<void>;
}

/** Seeds `db` and starts a hub on it; the caller closes the app. */
export async function startTestApp(db: SqlDatabase, options: TestAppOptions = {}): Promise<HubApp> {
  await seedHub(db, options.seed ?? standard);
  await options.prepare?.(db);
  return runTestApp(db, options);
}

export async function runTestApp(db: SqlDatabase, options: TestAppOptions): Promise<HubApp> {
  const clock = options.clock ?? { now: () => new Date(now) };
  let next = 1;
  const newId = () => `0190a8f0-0000-7000-a000-${(next++).toString(16).padStart(12, "0")}`;
  const target = new MemoryTarget();
  const backups = new BackupService({
    db,
    clock,
    newId,
    randomBytes: (count) => new Uint8Array(count).fill(5),
    sources: backupSources,
    targetFor: () => target,
    localOffset: () => 0,
    migrationBackupPath: "/tmp/backups",
    identity: async (recorded) => ({ hub_id: ids.hub, hub_version: HUB_VERSION, schema_fingerprint: recorded ?? "fp" }),
    onChanged: () => undefined,
  });
  const randomBytes = fixtureRandom();
  return HubApp.start({
    ...(options.plugins && { plugins: options.plugins }),
    ...(options.update && { update: options.update }),
    ...(options.modules && { modules: options.modules }),
    db,
    clock,
    scheduler: options.scheduler ?? new FakeScheduler(() => Date.parse(now)),
    newId: options.newId ?? newId,
    mobilePush: options.mobilePush,
    ...(options.wakeJobs && { wakeJobs: options.wakeJobs }),
    randomBytes,
    masterKey: testMasterKey,
    hub: { id: ids.hub, version: HUB_VERSION, install: "direct", addrs: ["127.0.0.1"], fingerprint: options.fingerprint ?? `${"A".repeat(43)}=` },
    epoch: 1,
    minClient: { desktop: "1.0.0", ios: "1.0.0" },
    backups,
    attachmentStore: unusedAttachmentStore,
    fsBlobStore: unusedFsBlobStore,
    dirWritable: async () => true,
  });
}
