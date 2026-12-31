// The module `plugins` of the real hub in the contract: its rows, a folder of its own, repositories and plugins in memory.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { JsonObject } from "@agent-bridge/protocol";

import type { HubApp } from "../../src/hub/app.js";
import { saveApproval } from "../../src/hub/db/repos/plugin-approvals.js";
import { insertPluginEvent } from "../../src/hub/db/repos/plugin-events.js";
import { changePlugin, insertPlugin, saveLibrary } from "../../src/hub/db/repos/plugins.js";
import { jsonObject } from "../../src/hub/handlers/context.js";
import type { PluginMachine } from "../../src/hub/modules/plugins/module.js";
import type { SecretBox } from "../../src/platform/crypto.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import { tarParts } from "../../src/shared/plugin-package.js";
import { answered, type Behaviour, FakePlugins, obliging } from "../hub/plugins/fake.js";
import { ids, now, type Seed } from "./fixtures.js";
import {
  account,
  iconPng,
  libraryFiles,
  libraryUrl,
  loginStep,
  newLibraryUrl,
  otherManifest,
  packageRef,
  pluginEvent,
  pluginKey,
  pluginManifest,
  pluginSettings,
  roomOptions,
  toolResult,
  upgradedManifest,
} from "./plugin-fixture.js";

const COMMIT = "c".repeat(40);
const icon = createHash("sha256").update(iconPng).digest("hex");
const refs = `001e# service=git-upload-pack\n0000014f${COMMIT} HEAD\0symref=HEAD:refs/heads/main\n0000`;

export function packed(files: Readonly<Record<string, JsonObject | Uint8Array>>): Uint8Array {
  const bytes = (value: JsonObject | Uint8Array) => (value instanceof Uint8Array ? value : new TextEncoder().encode(JSON.stringify(value)));
  return gzipSync(Buffer.concat(tarParts(Object.entries(files).map(([path, value]) => ({ path, bytes: bytes(value) })))));
}

const behaviour: Behaviour = obliging((method) => {
  if (method === "login/start") return answered(loginStep);
  if (method === "login/next") return answered({ kind: "done", account, secrets: { token: "fixture-token" } });
  if (method === "config/options") return answered({ options: roomOptions });
  if (method === "events/recent") return answered({ events: [jsonObject(pluginEvent)] });
  return method === "tools/call" ? answered(toolResult) : undefined;
});

export function contractPlugins(root: string): PluginMachine {
  const fake = new FakePlugins();
  fake.behaviour = behaviour;
  const archive = packed(libraryFiles);
  return {
    root,
    bun: "bun",
    env: {},
    spawn: fake.spawn,
    runner: { exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }) },
    http: async (url) => {
      if (url.includes("/info/refs")) return new Response(refs);
      return url.includes(`/archive/${COMMIT}.tar.gz`) ? new Response(archive.slice()) : new Response(null, { status: 404 });
    },
  };
}

/** Rows, folders and the uploaded package; the plugins are started after. */
export async function seedPlugins(db: SqlDatabase, seed: Seed, box: SecretBox, machine: PluginMachine, files: string): Promise<void> {
  const at = new Date(now);
  const offers = [
    { path: "plugins/fixture", icon, manifest: pluginManifest },
    { path: "plugins/other", manifest: otherManifest },
  ];
  const library = { name: "Fixture library", single: false, commit: COMMIT, offers, skipped: [] };
  await saveLibrary(db, { id: ids.pluginLibrary, url: libraryUrl, ...library }, at);
  const more = seed.kind === "pagination";
  if (more) await saveLibrary(db, { id: ids.secondPluginLibrary, url: newLibraryUrl, ...library }, at);
  for (const [id, key] of [[ids.plugin, pluginKey] as const, ...(more ? [[ids.secondPlugin, "second"] as const] : [])]) {
    const folder = `folder-${key}`;
    await mkdir(join(machine.root, "installed", folder), { recursive: true });
    await writeFile(join(machine.root, "installed", folder, "icon.png"), iconPng);
    await db.transaction(async (tx) => {
      await insertPlugin(tx, { id, library: { id: ids.pluginLibrary, path: "plugins/fixture" }, key, folder, manifest: pluginManifest, icon }, at);
      await changePlugin(tx, id, { account, settings: pluginSettings, sealed: box.seal(id, JSON.stringify({ token: "fixture-token" })) }, at, false);
    });
  }
  await saveApproval(
    db,
    "fixture-approval",
    {
      plugin: ids.plugin,
      folder: "folder-" + pluginKey,
      account: account.id,
      name: "send",
      arguments: { text: "hi" },
      caller: {},
      tool: { name: "send", title: "Send", description: "Send", input_schema: {}, confirm: true },
      card: { title: "Review message", plugin: "Fixture", verb: "Send", blocks: [{ kind: "text", text: "hi" }] },
    },
    at,
    new Date(at.getTime() + 86400000),
  );
  await db.transaction((tx) => insertPluginEvent(tx, { id: ids.pluginEvent, plugin: ids.plugin, event: pluginEvent, test: false }, at));
  if (more) await db.transaction((tx) => insertPluginEvent(tx, { id: ids.secondPluginEvent, plugin: ids.plugin, event: { ...pluginEvent, id: "message-2" }, test: false }, at));
  await mkdir(join(machine.root, "icons"), { recursive: true });
  await writeFile(join(machine.root, "icons", `${icon}.png`), iconPng);
  const upload = packed({ ...libraryFiles, "plugins/fixture/cove-plugin.json": JSON.parse(JSON.stringify(upgradedManifest)) });
  await mkdir(join(files, packageRef.slice(0, 2)), { recursive: true });
  await writeFile(join(files, packageRef.slice(0, 2), packageRef), upload);
  await db.query("insert into files (ref, size, mime, kind, created_at, updated_at) values ($1, $2, 'application/gzip', 'file', $3, $3)", [packageRef, upload.byteLength, at.toISOString()]);
}

/** Runs what is seeded, and opens the sign-in the fixtures answer. */
export async function startPlugins(app: HubApp, takeId: (id: string) => void): Promise<void> {
  const plugins = app.plugins?.plugins;
  if (plugins === undefined) throw new Error("the contract's hub has no plugins");
  await plugins.start();
  while (plugins.live(ids.plugin)?.phase !== "ready") await new Promise((resolve) => setImmediate(resolve));
  takeId(ids.pluginLogin);
  await plugins.logins.start(ids.plugin);
}
