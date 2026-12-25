// One client sets the logo, another reads the same bytes after the upload expired and the hub restarted.
import { expect, test } from "bun:test";
import { CLIENT_ROUTES, OPS, opMethod, UploadDoneSchema } from "../../src/ops/index.js";
import { DOMAIN_LOGO_MAX_BYTES, UNSENT_UPLOAD_TTL_MS } from "../../src/shared/constants.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { expectError, readResult } from "./case.js";
import { clientSecret } from "./hub-fixture.js";
import { changes, watch } from "./topics.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kLncAAAAASUVORK5CYII=", "base64");

test("a logo outlives its upload and a restart, a new one replaces it, and taking it away lets the content go", async () => {
  const f = await RealHubNodeFixture.create();
  const headers = { authorization: `Bearer ${clientSecret("owner")}` };
  async function upload(bytes: Uint8Array<ArrayBuffer>) {
    const opened = await f.http(
      new Request("https://contract.invalid/files/uploads", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ name: "logo.png", mime: "image/png", size: bytes.byteLength }),
      }),
    );
    const { upload: id } = CLIENT_ROUTES["POST /files/uploads"].response.parse(await opened.json());
    const done = await f.http(
      new Request(`https://contract.invalid/files/uploads/${id}`, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/octet-stream", "upload-offset": "0" },
        body: bytes,
      }),
    );
    return UploadDoneSchema.parse(await done.json()).ref;
  }
  const withTail = (size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set(PNG);
    return bytes;
  };
  try {
    await f.startHub();
    const owner = await f.openOwner();
    const phone = await f.openClient("phone");
    await watch(phone, "domain");
    const set = opMethod("domain/set_logo");
    const get = opMethod("domain/get");
    const logoOf = (reply: Awaited<ReturnType<typeof owner.call>>) => readResult(reply, OPS["domain/get"].result.pick({ domain: true })).domain.logo;
    const read = (ref: string) => f.http(new Request(`https://contract.invalid/files/${ref}`, { headers }));

    expect(logoOf(await phone.call(get, {}))).toBeUndefined();
    expectError(await owner.call(set, { logo: await upload(new Uint8Array([1, 2, 3])) }), "invalid_params");
    expectError(await owner.call(set, { logo: "0".repeat(64) }), "invalid_params");
    expectError(await owner.call(set, { logo: await upload(withTail(DOMAIN_LOGO_MAX_BYTES + 1)) }), "attachment_too_large");

    const first = await upload(withTail(PNG.byteLength));
    const second = await upload(withTail(PNG.byteLength + 1));
    expect(logoOf(await owner.call(set, { logo: first }))).toBe(first);
    expect(changes(phone.peer, "domain").length).toBeGreaterThan(0);
    expect(logoOf(await phone.call(set, { logo: second }))).toBe(second);

    f.clock.advance(UNSENT_UPLOAD_TTL_MS + 1);
    await f.hub.uploads.cleanup();
    expect((await read(first)).status).toBe(403);
    await f.stopHub();
    await f.startHub();
    const after = await f.openOwner();
    expect(logoOf(await after.call(get, {}))).toBe(second);
    expect((await read(second)).status).toBe(200);

    expect(logoOf(await after.call(set, {}))).toBeUndefined();
    expect((await f.hub.uploads.cleanup()).files).toBe(1);
    expect((await read(second)).status).toBe(403);
  } finally {
    await f.close();
  }
}, 30_000);
