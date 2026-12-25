// The parts of the plugin module put together: what it does with an uploaded package.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { LocalAttachmentStore } from "../../../src/hub/files/store.js";
import { pluginModule } from "../../../src/hub/modules/plugins/module.js";
import { PLUGIN_FOLDER_MAX_BYTES, PLUGIN_PACKAGE_MAX_BYTES } from "../../../src/shared/constants.js";
import { noopLogger } from "../../../src/shared/log.js";
import { PLUGIN_FOLDER_TOO_LARGE, packPluginFolder } from "../../../src/shared/plugin-folder.js";
import { openSchemaDatabase } from "../../db/database.js";
import { FakeScheduler, testSecretBox } from "../support/fakes.js";
import { FakePlugins } from "./fake.js";

const ref = "a".repeat(64);

/** A file of a size, of which nothing is on the disk. */
async function sized(path: string, bytes: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "");
  await truncate(path, bytes);
}

test("a package that is too large is refused as that, not as missing, and a folder that is too large is not read", async () => {
  await using stack = new AsyncDisposableStack();
  const { db } = stack.use(await openSchemaDatabase({ localOnly: true }));
  const root = await mkdtemp(join(tmpdir(), "cove-plugins-"));
  stack.defer(() => rm(root, { recursive: true, force: true }));
  const attachments = new LocalAttachmentStore(join(root, "files"));
  const module = pluginModule(
    { root: join(root, "plugins"), bun: "bun", env: {}, spawn: new FakePlugins().spawn, runner: { exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }, http: async () => new Response() },
    {
      db,
      clock: { now: () => new Date(0) },
      scheduler: new FakeScheduler(() => 0),
      newId: () => "id",
      secretBox: testSecretBox,
      hubVersion: "0.2.0",
      attachments,
      log: noopLogger,
      changed: () => undefined,
      received: () => undefined,
    },
  );
  expect(await module.upload(ref)).toMatchObject({ ok: false, error: "not_found" });
  await db.query("insert into files (ref, size, mime, kind, created_at, updated_at) values ($1, 1, 'application/gzip', 'file', now(), now())", [ref]);
  await sized(attachments.pathOf(ref), PLUGIN_PACKAGE_MAX_BYTES + 1);
  expect(await module.upload(ref)).toMatchObject({ ok: false, error: "attachment_too_large", data: { max_bytes: PLUGIN_PACKAGE_MAX_BYTES } });
  await sized(join(root, "folder", "video.mov"), PLUGIN_FOLDER_MAX_BYTES + 1);
  await expect(packPluginFolder(join(root, "folder"))).rejects.toThrow(PLUGIN_FOLDER_TOO_LARGE);
});
