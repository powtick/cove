import { expect } from "bun:test";
import { type JsonObject, METHODS } from "@agent-bridge/protocol";
import * as z from "zod";

import { AuthInfoSchema, CLIENT_ROUTES, ERRORS, type ErrorName, HttpErrorBodySchema, httpStatusOf, NOTIFY_EVENTS, OPS, opMethod, UploadDoneSchema } from "../../src/ops/index.js";
import { CODE_BACKOFF_BASE_MS, CODE_FREE_FAILURES_PER_ADDRESS, COVE_API_VERSION } from "../../src/shared/constants.js";
import { type ContractTarget, readResult, rpc } from "./case.js";
import { type Actor, clientRelease, domainName, ids, now } from "./fixtures.js";

/** The body of a pairing call: a code from `client/create_pairing` (or the setup QR) and the new client's facts. */
export const pairing = {
  code: "cvt_fixture_one_time_code",
  client: {
    kind: "desktop",
    app_version: "9.0.0",
    device_name: "Fixture second desktop",
    platform: "linux",
    os_version: "fixture-os",
    client_id: ids.ownerSecondClient,
  },
} as const;

const origin = "https://contract.invalid";
const json = (value: JsonObject): RequestInit => ({ body: JSON.stringify(value), headers: { "Content-Type": "application/json" } });

function request(target: ContractTarget, path: string, method = "GET", init?: RequestInit) {
  if (target.http === undefined) throw new Error("the selected suite needs an in-process HTTP handler");
  return target.http(new Request(`${origin}${path}`, { ...init, method }));
}

async function credential(target: ContractTarget, actor: Actor): Promise<string> {
  if (target.credential === undefined) throw new Error("the selected suite needs fixture client credentials");
  return target.credential(actor);
}

const bearer = (credential: string) => ({ Authorization: `Bearer ${credential}` });

async function error(response: Response, name: ErrorName, expected?: JsonObject) {
  expect(response.status).toBe(httpStatusOf(name));
  const body = HttpErrorBodySchema.parse(await response.json()).error;
  expect(body.name).toBe(name);
  expect(body.retryable).toBe(ERRORS[name].retryable);
  if (expected !== undefined) expect(body).toMatchObject(expected);
}

export async function checkPublicHttp(target: ContractTarget) {
  const health = await request(target, "/healthz");
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ status: "ok" });
  const info = await request(target, "/auth/info");
  expect(info.status).toBe(200);
  const body = AuthInfoSchema.parse(await info.json());
  expect(body).toMatchObject({ hub_id: ids.hub, domain_name: domainName, setup_done: true, api: { min: COVE_API_VERSION, max: COVE_API_VERSION } });
  expect(body.latest_client).toEqual(clientRelease(body.hub_version));
  expect(AuthInfoSchema.safeParse({ ...body, latest_client: undefined }).success).toBe(true);
  for (const invalid of [{ version: "../" }, { target: "linux-arm64" }, { size: 0 }, { sha256: "bad" }]) {
    const desktop = { ...body.latest_client?.desktop, ...invalid };
    expect(AuthInfoSchema.safeParse({ ...body, latest_client: { desktop } }).success).toBe(false);
  }
}

/** Pairing codes are rate-limited per source address; a real code pairs the second client of the same user. */
export async function checkPairingBackoff(target: ContractTarget) {
  if (target.advance === undefined) throw new Error("the selected suite needs an injected clock");
  const bad = { ...pairing, code: "cvt_incorrect_fixture_code" };
  for (let i = 0; i < CODE_FREE_FAILURES_PER_ADDRESS; i++) {
    await error(await request(target, "/auth/pair", "POST", json(bad)), "code_invalid");
  }
  const retry = { retry_after_s: Math.ceil(CODE_BACKOFF_BASE_MS / 1_000) };
  // The wire contract leaves the response to the attempt that starts the backoff unspecified.
  const triggering = await request(target, "/auth/pair", "POST", json(bad));
  if (triggering.status === httpStatusOf("rate_limited")) await error(triggering, "rate_limited", retry);
  else await error(triggering, "code_invalid");
  await error(await request(target, "/auth/pair", "POST", json(pairing)), "rate_limited", retry);
  await target.advance(Date.parse(now) + CODE_BACKOFF_BASE_MS);
  const owner = await target.open("owner");
  let code: string;
  try {
    code = readResult(await rpc(owner)(opMethod("client/create_pairing"), { request_id: ids.request }), OPS["client/create_pairing"].result).code;
  } finally {
    await owner.close();
  }
  const success = await request(target, "/auth/pair", "POST", json({ ...pairing, code }));
  expect(success.status).toBe(200);
  const result = CLIENT_ROUTES["POST /auth/pair"].response.parse(await success.json());
  expect(result).toMatchObject({ client_id: ids.ownerSecondClient, device_id: ids.personalDevice });
  expect(result.credential.length).toBeGreaterThan(0);
}

export async function checkRevokedCredential(target: ContractTarget, route: "/abp" | "/notify") {
  const key = await credential(target, "owner_second");
  const owner = await target.open("owner");
  try {
    readResult(await rpc(owner)(opMethod("client/revoke"), { client: ids.ownerSecondClient }), z.object({}));
    const headers = new Headers(bearer(key));
    if (route === "/abp") {
      headers.set("Connection", "Upgrade");
      headers.set("Upgrade", "websocket");
      headers.set("Sec-WebSocket-Version", "13");
      headers.set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==");
    }
    await error(await request(target, route, "GET", { headers }), "credential_revoked");
  } finally {
    await owner.close();
  }
}

export async function checkUploadResume(target: ContractTarget) {
  const owner = await credential(target, "owner");
  const secondClient = await credential(target, "recipient");
  const meta = { name: "fixture.txt", mime: "text/plain", size: 5 };
  const begin = await request(target, "/files/uploads", "POST", { ...json(meta), headers: { ...bearer(owner), "Content-Type": "application/json" } });
  expect(begin.status).toBe(201);
  const created = CLIENT_ROUTES["POST /files/uploads"].response.parse(await begin.json());
  expect(created.offset).toBe(0);
  const upload = `/files/uploads/${encodeURIComponent(created.upload)}`;
  const write = (offset: number, body: string) =>
    request(target, upload, "PATCH", { headers: { ...bearer(owner), "Content-Type": "application/octet-stream", "Upload-Offset": String(offset) }, body });
  const a = await write(0, "ab");
  expect(a.status).toBe(204);
  expect(a.headers.get("Upload-Offset")).toBe("2");
  const head = await request(target, upload, "HEAD", { headers: bearer(owner) });
  expect(head.ok).toBe(true);
  expect(head.headers.get("Upload-Offset")).toBe("2");
  await error(await write(0, "ab"), "offset_mismatch", { offset: 2 });
  const b = await write(2, "cde");
  expect(b.status).toBe(200);
  const completed = UploadDoneSchema.parse(await b.json());
  expect(completed).toMatchObject({ ...meta, kind: "file" });
  const file = `/files/${encodeURIComponent(completed.ref)}`;
  const stored = await request(target, file, "GET", { headers: bearer(owner) });
  expect(stored.status).toBe(200);
  expect(await stored.text()).toBe("abcde");
  const range = await request(target, file, "GET", { headers: { ...bearer(owner), Range: "bytes=1-2" } });
  expect(range.status).toBe(206);
  expect(await range.text()).toBe("bc");
  // One domain, one user: another paired client reads the same bytes.
  const shared = await request(target, file, "GET", { headers: bearer(secondClient) });
  expect(shared.status).toBe(200);
  expect(await shared.text()).toBe("abcde");
}

const notifyEvent = z.discriminatedUnion("event", [
  z.object({ event: z.literal("sync"), data: NOTIFY_EVENTS.sync }),
  z.object({ event: z.literal("posted"), data: NOTIFY_EVENTS.posted }),
  z.object({ event: z.literal("withdrawn"), data: NOTIFY_EVENTS.withdrawn }),
]);

/** Reads complete SSE events across arbitrary chunks, without waiting for the stream to finish. */
export function eventReader(reader: { read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }> }) {
  const decoder = new TextDecoder();
  let buffer = "";
  return async function next() {
    for (;;) {
      const boundary = /\r?\n\r?\n/.exec(buffer);
      if (boundary !== null) {
        const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const event = lines
          .find((line) => line.startsWith("event:"))
          ?.slice("event:".length)
          .trim();
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice("data:".length).trimStart())
          .join("\n");
        if (data.length > 0) return notifyEvent.parse({ event, data: JSON.parse(data) });
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done || chunk.value === undefined) throw new Error("notify stream closed before the expected event");
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
}

export async function checkNotifySync(target: ContractTarget) {
  if (target.emitPending === undefined) throw new Error("the selected suite needs an upstream interaction fixture");
  const key = await credential(target, "owner");
  const connect = async () => {
    const response = await request(target, "/notify", "GET", { headers: bearer(key) });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("expected a notify event stream");
    return reader;
  };
  const first = await connect();
  let interaction: string;
  let occurrence: string;
  let newOccurrence: string;
  try {
    const init = await eventReader(first)();
    if (init.event !== "sync") throw new Error("the first notify event must be sync");
    expect(init.data.items).toHaveLength(1);
    const item = init.data.items[0];
    if (item?.interaction === undefined || item.occurrence === undefined) throw new Error("expected a pending question in the initial sync");
    expect(item.session).toBe(ids.session);
    interaction = item.interaction;
    occurrence = item.occurrence;
  } finally {
    await first.cancel();
  }

  const second = await target.open("owner_second");
  try {
    readResult(await rpc(second)("interaction/respond", { session: ids.session, interaction, occurrence, option: "allow" }), METHODS["interaction/respond"].result);
    newOccurrence = await target.emitPending(ids.secondSession, "fixture-new-question");
  } finally {
    await second.close();
  }

  const resumed = await connect();
  try {
    const init = await eventReader(resumed)();
    if (init.event !== "sync") throw new Error("reconnected notify stream must start with sync");
    expect(init.data.items).toHaveLength(1);
    expect(init.data.items[0]).toMatchObject({ session: ids.secondSession, interaction: "fixture-new-question", occurrence: newOccurrence });
  } finally {
    await resumed.cancel();
  }
}
