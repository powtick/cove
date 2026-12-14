// Attachment refs through the production launch path. HTTP runs directly against the hub router.
import { expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { InputReceiptSchema } from "@agent-bridge/protocol";

import { getUpload, sessionsUsing } from "../../src/hub/db/repos/files.js";
import type { NodeRuntime } from "../../src/node/runtime.js";
import { CLIENT_ROUTES, HttpErrorBodySchema, OPS, opMethod, UploadDoneSchema } from "../../src/ops/index.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { expectError, readResult } from "./case.js";
import { ids } from "./fixtures.js";
import { clientSecret, nodeSecret } from "./hub-fixture.js";

const origin = "https://contract.invalid";
const contents = "abcde";
const meta = { name: "notes.txt", mime: "text/plain", size: contents.length };
const firstChunk = contents.slice(0, 2);
const remainingChunk = contents.slice(2);
const owner = clientSecret("owner");
const secondClient = clientSecret("recipient");
const unuploadedRef = "0".repeat(64);

function request(f: RealHubNodeFixture, method: string, path: string, token: string, headers: Record<string, string> = {}, body?: string) {
  return f.http(new Request(`${origin}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...headers }, ...(body === undefined ? {} : { body }) }));
}

async function beginUpload(f: RealHubNodeFixture, token: string, size: number) {
  const response = await request(f, "POST", "/files/uploads", token, { "content-type": "application/json" }, JSON.stringify({ ...meta, size }));
  expect(response.status).toBe(201);
  return CLIENT_ROUTES["POST /files/uploads"].response.parse(await response.json()).upload;
}

function append(f: RealHubNodeFixture, token: string, upload: string, offset: number, body: string) {
  return request(f, "PATCH", `/files/uploads/${upload}`, token, { "content-type": "application/octet-stream", "upload-offset": String(offset) }, body);
}

async function uploadFile(f: RealHubNodeFixture, token: string, text: string) {
  const upload = await beginUpload(f, token, text.length);
  const last = await append(f, token, upload, 0, text);
  expect(last.status).toBe(200);
  return { upload, file: UploadDoneSchema.parse(await last.json()) };
}

async function refuses(response: Response, status: number, name: string) {
  expect(response.status).toBe(status);
  expect(HttpErrorBodySchema.parse(await response.json()).error.name).toBe(name);
}

async function duringLaunch(f: RealHubNodeFixture, ref: string, probe?: (node: NodeRuntime, session: string) => Promise<void>) {
  const project = join(f.homeDir, "project");
  await mkdir(project);
  const downloads: { url: string; status: number; error?: string }[] = [];
  const node = await f.startNode({
    configure: async (node) => {
      await node.repos.register(project, "added", ids.plainWorkspace);
    },
    httpClient: {
      async download({ url, bearerToken }) {
        const response = await f.http(new Request(url, { headers: { authorization: `Bearer ${bearerToken}` } }));
        const error = response.ok ? undefined : HttpErrorBodySchema.parse(await response.json()).error.name;
        downloads.push({ url: new URL(url).pathname, status: response.status, ...(error === undefined ? {} : { error }) });
        const disposition = response.headers.get("content-disposition");
        return {
          ok: response.ok,
          status: response.status,
          ...(response.ok ? { bytes: new Uint8Array(await response.arrayBuffer()) } : {}),
          ...(disposition === null ? {} : { contentDisposition: disposition }),
        };
      },
    },
  });
  await f.waitForLinks(node);
  await f.wire.settled();
  const observed = Promise.withResolvers<{ readonly session: string; readonly carried: boolean }>();
  const launched = Promise.withResolvers<boolean>();
  const stagedFirstInput = Promise.withResolvers<string | undefined>();
  const off = node.bridge.onInput((input) => {
    if (input.type === "launch_result") launched.resolve(input.ok);
    if (input.type === "attachment_staged" && input.ref === ref) stagedFirstInput.resolve(input.path);
  });
  f.wire.beforeNodeFrame = (device, frame) => {
    if (device !== ids.personalDevice || frame.type !== "launch_params") return undefined;
    const carried = f.hub.launches.carries(device, ref);
    const processing = probe?.(node, frame.session) ?? Promise.resolve();
    return processing.then(
      () => observed.resolve({ session: frame.session, carried }),
      (err: unknown) => observed.reject(err),
    );
  };

  const client = await f.openOwner();
  try {
    const call = client.call(opMethod("session/create"), {
      request_id: ids.request,
      device: ids.personalDevice,
      agent: probeAgent,
      place: { workspace: ids.plainWorkspace },
      first_input: { input_id: ids.queuedFirst, parts: [{ type: "attachment", ref, name: meta.name }] },
    });
    // The reply and the node query travel on different lanes. Both must be observed.
    const [reply, early] = await Promise.all([call, observed.promise]);
    const result = readResult(reply, OPS["session/create"].result);
    expect(early).toEqual({ session: result.session.id, carried: true });
    expect(result.first_input?.input_id).toBe(ids.queuedFirst);
    expect(await sessionsUsing(f.db, ref)).toEqual([result.session.id]);
    expect(await launched.promise).toBe(true);
    // Once the synthetic agent displays Echo's ready prompt, Bridge requests the actual first input's attachment.
    if (probe !== undefined) f.emitTerminal(">");
    return { session: result.session.id, downloads, firstInputPath: probe === undefined ? undefined : await stagedFirstInput.promise };
  } finally {
    off();
    await client.peer.close();
  }
}

test("B4 real node and hub: first input is registered in flight and records the file use", async () => {
  const f = await RealHubNodeFixture.create();
  try {
    await f.startHub();
    const { upload, file } = await uploadFile(f, owner, contents);
    await duringLaunch(f, file.ref);
    expect((await getUpload(f.db, upload))?.expires_at).toBeNull();
  } finally {
    await f.close();
  }
});

test("B4 real node and hub: resume, range and the first input's in-flight download serve the right bytes", async () => {
  const f = await RealHubNodeFixture.create();
  try {
    await f.startHub();
    const upload = await beginUpload(f, owner, contents.length);
    const first = await append(f, owner, upload, 0, firstChunk);
    expect(first.status).toBe(204);
    expect(first.headers.get("upload-offset")).toBe(String(firstChunk.length));
    const head = await request(f, "HEAD", `/files/uploads/${upload}`, owner);
    expect(head.ok).toBe(true);
    expect(head.headers.get("upload-offset")).toBe(String(firstChunk.length));
    await refuses(await append(f, owner, upload, 0, remainingChunk), 409, "offset_mismatch");
    const resumed = await append(f, owner, upload, firstChunk.length, remainingChunk);
    expect(resumed.status).toBe(200);
    const file = UploadDoneSchema.parse(await resumed.json());
    const download = `/files/${file.ref}`;
    const range = await request(f, "GET", download, owner, { range: "bytes=1-2" });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 1-2/${contents.length}`);
    expect(await range.text()).toBe("bc");
    const pastEnd = await request(f, "GET", download, owner, { range: `bytes=${contents.length}-` });
    expect(pastEnd.status).toBe(416);
    expect(pastEnd.headers.get("content-range")).toBe(`bytes */${contents.length}`);
    // One user, one domain: every paired client reads content the hub stores.
    const shared = await request(f, "GET", download, secondClient);
    expect(shared.status).toBe(200);
    expect(await shared.text()).toBe(contents);
    let staged: string | undefined;
    const { downloads: nodeDownloads, firstInputPath } = await duringLaunch(f, file.ref, async (node, session) => {
      expect(await sessionsUsing(f.db, file.ref)).toEqual([]);
      staged = await node.attachments.stage(session, file.ref);
      await refuses(await request(f, "GET", `/node/files/${file.ref}`, nodeSecret(ids.otherDevice)), 403, "forbidden");
    });
    expect(nodeDownloads).toEqual([
      { url: `/node/files/${file.ref}`, status: 200 },
      { url: `/node/files/${file.ref}`, status: 200 },
    ]);
    if (staged === undefined || firstInputPath === undefined) throw new Error("the node did not stage the attachment");
    expect(await readFile(staged, "utf8")).toBe(contents);
    expect(await readFile(firstInputPath, "utf8")).toBe(contents);
  } finally {
    await f.close();
  }
});

test("B4 gateway: message attachments are authorized and recorded before reaching the node", async () => {
  const f = await RealHubNodeFixture.create();
  try {
    await f.startHub();
    const { file: initial } = await uploadFile(f, owner, contents);
    const { session } = await duringLaunch(f, initial.ref);
    const { file: mine } = await uploadFile(f, owner, "shared with the session");
    const client = await f.openOwner();
    try {
      // A ref nobody finished uploading is unavailable to a message, whichever client it came from.
      const unavailable = [{ type: "attachment", ref: unuploadedRef, name: meta.name }];
      for (const method of ["session/prompt", "session/steer"]) {
        expectError(await client.call(method, { session, input_id: ids.queuedSecond, parts: unavailable }), "attachment_unavailable");
      }
      expect(await sessionsUsing(f.db, unuploadedRef)).toEqual([]);
      const accepted = await client.call("session/prompt", { session, input_id: ids.queuedSecond, when_busy: "queue", parts: [{ type: "attachment", ref: mine.ref, name: meta.name }] });
      expect(readResult(accepted, InputReceiptSchema).input_id).toBe(ids.queuedSecond);
      expect(await sessionsUsing(f.db, mine.ref)).toEqual([session]);
    } finally {
      await client.peer.close();
    }
    const path = `/files/${mine.ref}`;
    const shared = await request(f, "GET", path, secondClient);
    expect(shared.status).toBe(200);
    expect(await shared.text()).toBe("shared with the session");
  } finally {
    await f.close();
  }
});
