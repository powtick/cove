// The owner edits on one credential, another client reads the same bytes after expiry and reboot.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { LocalBackupTarget } from "../../src/hub/backup/local-target.js";
import { CLIENT_ROUTES, OPS, opMethod, UploadDoneSchema } from "../../src/ops/index.js";
import { AVATAR_MAX_BYTES, UNSENT_UPLOAD_TTL_MS } from "../../src/shared/constants.js";
import { noopLogger } from "../../src/shared/log.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { expectError, readResult } from "./case.js";
import { clientSecret } from "./hub-fixture.js";
import { changes, watch } from "./topics.js";

test("profile fields compose, avatars survive expiration and reboot, and reset releases unused content", async () => {
  const f = await RealHubNodeFixture.create();
  const headers = { authorization: `Bearer ${clientSecret("owner")}` };
  async function upload(bytes: Uint8Array<ArrayBuffer>) {
    const response = await f.http(
      new Request("https://contract.invalid/files/uploads", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ name: "photo.png", mime: "image/png", size: bytes.byteLength }),
      }),
    );
    const { upload: id } = CLIENT_ROUTES["POST /files/uploads"].response.parse(await response.json());
    const result = await f.http(
      new Request(`https://contract.invalid/files/uploads/${id}`, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/octet-stream", "upload-offset": "0" },
        body: bytes,
      }),
    );
    return UploadDoneSchema.parse(await result.json()).ref;
  }
  try {
    await f.startHub();
    const owner = await f.openOwner();
    const phone = await f.openClient("phone");
    await watch(phone, "domain");
    const read = opMethod("profile/get");
    const write = opMethod("profile/update");
    expect(readResult(await phone.call(read, {}), OPS["profile/get"].result)).toEqual({ profile: { name: "Alex" }, avatar_max_bytes: AVATAR_MAX_BYTES });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kLncAAAAASUVORK5CYII=", "base64");
    const ref = await upload(png);
    const invalid = await upload(new Uint8Array([1, 2, 3]));
    expectError(await owner.call(write, { field: "avatar", avatar: invalid }), "invalid_params");
    expectError(await owner.call(write, { field: "avatar", avatar: "0".repeat(64) }), "invalid_params");
    const large = new Uint8Array(AVATAR_MAX_BYTES + 1);
    large.set(png);
    expectError(await owner.call(write, { field: "avatar", avatar: await upload(large) }), "attachment_too_large");
    expectError(await owner.call(write, { field: "name", name: "  " }), "invalid_params");
    await Promise.all([owner.call(write, { field: "name", name: "  Mei  " }), phone.call(write, { field: "avatar", avatar: ref })]);
    expect(changes(phone.peer, "domain").length).toBeGreaterThan(0);
    expect(readResult(await phone.call(read, {}), OPS["profile/get"].result).profile).toEqual({ name: "Mei", avatar: ref });
    f.clock.advance(UNSENT_UPLOAD_TTL_MS + 1);
    await f.hub.uploads.cleanup();
    await f.stopHub();
    const errors: unknown[] = [];
    await f.startHub({ ...noopLogger, error: (event, fields) => errors.push({ event, ...fields }) });
    const after = await f.openOwner();
    expect(readResult(await after.call(read, {}), OPS["profile/get"].result).profile).toEqual({ name: "Mei", avatar: ref });
    const get = () => f.http(new Request(`https://contract.invalid/files/${ref}`, { headers }));
    expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(png);
    const stored = f.attachmentStore.pathOf(ref);
    const fileRoot = dirname(dirname(stored));
    const backups = new LocalBackupTarget(join(f.homeDir, "backups"));
    const backup = backups.locate("profile");
    await backups.create(backup);
    const relativeFile = relative(fileRoot, stored);
    expect(await backups.copyTree(backup, fileRoot, "data/files", undefined)).toContain(relativeFile);
    expect(readResult(await after.call(write, { field: "avatar" }), OPS["profile/update"].result).profile).toEqual({ name: "Mei" });
    expect((await f.hub.uploads.cleanup()).files).toBe(1);
    expect((await get()).status).toBe(403);
    expect(await readFile(backups.pathOf(backup, join("data/files", relativeFile)))).toEqual(png);
    await f.db.query("delete from domain_profiles");
    expectError(await after.call(opMethod("profile/get"), {}), "internal");
    expectError(await after.call(write, { field: "name", name: "Mei" }), "internal");
    expect(errors).toEqual(["profile/get", "profile/update"].map((op) => ({ event: "op_failed", op, code: "internal_error", request_id: expect.any(String) })));
    expect(JSON.stringify(errors)).not.toContain("the domain has no profile");
  } finally {
    await f.close();
  }
});
