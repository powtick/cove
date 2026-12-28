// Launches in flight and `launch_params`, in the order things really happen: Bridge sends `launch` before the hub
// has the `session/create` answer, so the node asks for parameters and attachments before the `sessions` row exists.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { recordUses } from "../../../src/hub/db/repos/files.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { type AttachmentAccessDeps, nodeDownload } from "../../../src/hub/files/access.js";
import { LocalAttachmentStore } from "../../../src/hub/files/store.js";
import { Uploads } from "../../../src/hub/files/uploads.js";
import { launchParams } from "../../../src/hub/sessions/launch-params.js";
import { InFlightLaunches, type Launch } from "../../../src/hub/sessions/launches.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { LAUNCH_IN_FLIGHT_TTL_MS } from "../../../src/shared/constants.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { testSecretBox } from "../support/fakes.js";

let nowMs = Date.parse("2026-12-07T09:00:00.000Z");
const clock = { now: () => new Date(nowMs) };
let harness: TestDatabase;
let db: SqlDatabase;
let root: string;
let counter = 0;
const newId = () => `id-${String(++counter).padStart(6, "0")}`;
const launch = (over: Partial<Launch> = {}): Launch => ({ id: "launch-1", device: "d1", subdir: "packages/app", service: null, refs: [], ...over });

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  root = await mkdtemp(join(tmpdir(), "cove-launch-"));
  const now = clock.now();
  for (const id of ["d1", "d2"]) {
    await insertDevice(db, { id, hardware_id: `hw-${id}`, name: id, platform: "macos" }, now);
    await insertNode(db, { device_id: id, host_id: `host-${id}`, version: "0.1.0", protocol: 1, install: "direct" }, now);
  }
});

afterAll(async () => {
  await harness.close();
  await rm(root, { recursive: true, force: true });
});

describe("InFlightLaunches", () => {
  test("finds a launch until it is removed or too old", () => {
    const launches = new InFlightLaunches(clock);
    launches.add(launch({ refs: ["r1"] }));
    expect(launches.find("launch-1")?.device).toBe("d1");
    expect(launches.carries("d1", "r1")).toBe(true);
    expect(launches.carries("d2", "r1")).toBe(false);
    expect(launches.carries("d1", "r2")).toBe(false);
    launches.remove("launch-1");
    expect(launches.find("launch-1")).toBeUndefined();
    launches.add(launch({ id: "launch-2", refs: ["r1"] }));
    nowMs += LAUNCH_IN_FLIGHT_TTL_MS;
    expect(launches.find("launch-2")).toBeUndefined();
    expect(launches.carries("d1", "r1")).toBe(false);
  });
});

describe("launch_params and the first input's attachments", () => {
  test("the launch reaches the node before the hub writes the session", async () => {
    const store = new LocalAttachmentStore(root);
    const uploads = new Uploads({ db, clock, newId, store });
    const opened = await uploads.create({ name: "spec.md", mime: "text/markdown", size: 4 });
    if (!opened.ok) throw new Error(opened.error);
    async function* body() {
      yield new TextEncoder().encode("spec");
    }
    const done = await uploads.append(opened.value.upload, 0, body());
    if (!done.ok || !done.value.done) throw new Error("upload not done");
    const ref = done.value.file.ref;

    const launches = new InFlightLaunches(clock);
    const access: AttachmentAccessDeps = { db, store, launching: (d, r) => launches.carries(d, r) };
    launches.add(launch({ id: "launch-new", refs: [ref] }));

    // Bridge launched: no `sessions` row yet.
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-new", launch_id: "launch-new" })).toEqual({ ok: true, value: { subdir: "packages/app", env: {} } });
    expect((await nodeDownload(access, "d1", { ref })).ok).toBe(true);
    // Another node with this node's launch id, or without one, gets nothing.
    const plugins = { tools: true as const, skills: [{ plugin: "notes", text: "Notes" }] };
    expect(await launchParams({ db, launches, secretBox: testSecretBox, pluginParams: async () => plugins }, "d1", { session: "s-new", launch_id: "launch-new" })).toEqual({
      ok: true,
      value: { subdir: "packages/app", env: {}, ...plugins },
    });
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d2", { session: "s-new", launch_id: "launch-new" })).toEqual({ ok: false, error: "forbidden" });
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-new" })).toEqual({ ok: false, error: "forbidden" });
    expect(await nodeDownload(access, "d2", { ref })).toEqual({ ok: false, error: "forbidden" });

    // The answer came: the row and the uses are written, then the note goes.
    await db.query(
      `insert into sessions (id, node_device_id, created_by, subdir, opened_at, created_at, updated_at)
       values ('s-new', 'd1', '{"kind":"device","device":"d1"}', 'packages/app', $1, $1, $1)`,
      [clock.now().toISOString()],
    );
    await recordUses(db, { session: "s-new", refs: [ref], newId }, clock.now());
    launches.remove("launch-new");
    // A relaunch later (after a hub restart the note is gone too) goes by the row.
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-new", launch_id: "launch-new" })).toEqual({ ok: true, value: { subdir: "packages/app", env: {} } });
    expect((await nodeDownload(access, "d1", { ref })).ok).toBe(true);
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d2", { session: "s-new" })).toEqual({ ok: false, error: "forbidden" });
  });

  test("a resume's launch is for its own session only; no subdir is the workspace root", async () => {
    const launches = new InFlightLaunches(clock);
    launches.add(launch({ id: "launch-resume", session: "s-old", subdir: null }));
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-old", launch_id: "launch-resume" })).toEqual({ ok: true, value: { env: {} } });
    expect(await launchParams({ db, launches, secretBox: testSecretBox }, "d1", { session: "s-other", launch_id: "launch-resume" })).toEqual({ ok: false, error: "forbidden" });
  });
});
