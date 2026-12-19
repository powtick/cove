// Unit tests for Commit 1 shared helpers, schemas (cli-socket), logger, atomic JSON files, and crypto helpers.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";

import { ControlRequestError } from "../../src/node/hub-link/control.js";
import { buildWsUrl } from "../../src/node/hub-link/links.js";
import { constantTimeEqual, normalizeFingerprint, randomToken, sha256Hex } from "../../src/platform/crypto.js";
import { readJsonFile, removeIfExists, writeJsonAtomic } from "../../src/shared/json-file.js";
import { closeReasonCode, createLogger, errorCodeForLog } from "../../src/shared/log.js";
import { CliSocketRequestSchema, CliSocketResponseSchema } from "../../src/shared/schemas/index.js";
import { posixHost } from "../support/platform.js";
import { FakeClock } from "./helpers.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-node-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("shared/log", () => {
  test("keeps the aggregator's host_unreachable close reason and drops free-form details", () => {
    expect(closeReasonCode("host_unreachable")).toBe("host_unreachable");
    expect(closeReasonCode("host_unreachable private detail")).toBe("closed");
  });

  test("keeps secrets out of free-form error messages and diagnostic reasons", () => {
    const clock = new FakeClock(Date.UTC(2026, 11, 7, 1, 2, 3));
    const lines: string[] = [];
    const log = createLogger({ now: () => clock.now(), write: (line) => lines.push(line) });

    const secret = "fixture-sentinel-secret-999";
    const plainErr = new Error(`upstream rejected Bearer ${secret}`);
    const errnoErr = Object.assign(new Error(`open failed with ${secret}`), { code: "EACCES" });
    const namedErr = new Error(`boom ${secret}`);
    namedErr.name = `CustomSecretName_${secret}`;
    const controlErr = new ControlRequestError({ name: "invalid_credentials", retryable: false, message: `bad ${secret}` });

    log.error("free_form_redacted", {
      error: plainErr,
      err: errnoErr,
      bad_name: namedErr,
      control_err: controlErr,
      reason: `launch failed because ${secret}`,
      message: `store error ${secret}`,
      detail: `stack detail ${secret}`,
      code: `not-a-fixed-code ${secret}`,
      nested: { reason: `nested ${secret}`, error: `Bearer ${secret}` },
    });

    log.warn("allowlisted_codes_preserved", {
      code: errorCodeForLog(errnoErr),
      reason: "launch_failed",
      error: "ERR_TLS_CERT_ALTNAME_INVALID",
      nested: { reason: "signal:SIGTERM", code: "exit:1" },
    });

    expect(lines).toHaveLength(2);
    expect(lines.join("\n").includes(secret)).toBe(false);

    const redacted = z.record(z.string(), z.unknown()).parse(JSON.parse(lines[0] ?? "{}"));
    expect(redacted.error).toEqual({ name: "Error", code: "internal_error" });
    expect(redacted.err).toEqual({ name: "Error", code: "EACCES" });
    expect(redacted.bad_name).toEqual({ name: "Error", code: "internal_error" });
    expect(redacted.control_err).toEqual({ name: "ControlRequestError", code: "invalid_credentials" });
    expect(redacted.reason).toBe("[redacted]");
    expect(redacted.message).toBe("[redacted]");
    expect(redacted.detail).toBe("[redacted]");
    expect(redacted.code).toBe("[redacted]");
    expect(redacted.nested).toEqual({ reason: "[redacted]", error: "[redacted]" });

    const allowed = z.record(z.string(), z.unknown()).parse(JSON.parse(lines[1] ?? "{}"));
    expect(allowed.code).toBe("EACCES");
    expect(allowed.reason).toBe("launch_failed");
    expect(allowed.error).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
    expect(allowed.nested).toEqual({ reason: "signal:SIGTERM", code: "exit:1" });
  });

  test("writes one-line JSON with session/request_id and redacts secrets and bodies", () => {
    const clock = new FakeClock(Date.UTC(2026, 11, 7, 1, 2, 3));
    const lines: string[] = [];
    const log = createLogger({ now: () => clock.now(), write: (line) => lines.push(line) });
    const scoped = log.child({ session: "s1", request_id: "r1" });

    scoped.info("launch_ok", {
      token: "secret-tok",
      credential: "cred-123",
      access_token: "st-456",
      body: "private message content",
      nested: { authorization: "fixture-authorization", env: { PROVIDER_API_KEY: "fixture-model-key", PROVIDER_AUTH_TOKEN: "fixture-bearer" }, ok: true },
      port: 8080,
    });

    expect(lines).toHaveLength(1);
    const parsed = z.record(z.string(), z.unknown()).parse(JSON.parse(lines[0] ?? "{}"));
    expect(parsed.at).toBe("2026-12-07T01:02:03.000Z");
    expect(parsed.level).toBe("info");
    expect(parsed.event).toBe("launch_ok");
    expect(parsed.session).toBe("s1");
    expect(parsed.request_id).toBe("r1");
    expect(parsed.token).toBe("[redacted]");
    expect(parsed.credential).toBe("[redacted]");
    expect(parsed.access_token).toBe("[redacted]");
    expect(parsed.body).toBe("[redacted]");
    expect(parsed.nested).toEqual({ authorization: "[redacted]", env: { PROVIDER_API_KEY: "[redacted]", PROVIDER_AUTH_TOKEN: "[redacted]" }, ok: true });
    expect(parsed.port).toBe(8080);
  });
});

describe("shared/json-file", () => {
  const SampleSchema = z.object({ format: z.literal(1), value: z.string() });

  test("writes atomically with 0700 dir and 0600 file and validates via zod on read", async () => {
    const base = makeTempDir();
    const target = join(base, "secure", "state.json");
    await writeJsonAtomic(target, { format: 1, value: "hello" });

    if (posixHost) {
      expect(statSync(join(base, "secure")).mode & 0o777).toBe(0o700);
      expect(statSync(target).mode & 0o777).toBe(0o600);
    }

    const ok = await readJsonFile(target, SampleSchema);
    expect(ok).toEqual({ ok: true, value: { format: 1, value: "hello" } });

    await writeJsonAtomic(target, { format: 1, value: "updated" });
    expect(await readJsonFile(target, SampleSchema)).toEqual({ ok: true, value: { format: 1, value: "updated" } });

    await removeIfExists(target);
    const missing = await readJsonFile(target, SampleSchema);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.kind).toBe("missing");
  });

  test("reports schema mismatch without throwing", async () => {
    const target = join(makeTempDir(), "bad.json");
    await writeJsonAtomic(target, { format: 2, value: 123 });
    const bad = await readJsonFile(target, SampleSchema);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.kind).toBe("invalid");
  });
});

describe("shared/schemas cli-socket", () => {
  test("parses valid cli-socket frames", () => {
    const req = CliSocketRequestSchema.parse({
      id: "c1",
      kind: "call",
      op: "session/list",
      params: {},
      session_id: "s1",
    });
    expect(req.kind).toBe("call");
    const res = CliSocketResponseSchema.parse({
      id: "c1",
      ok: false,
      error: { name: "invalid_credentials", retryable: false, message: "unknown session" },
    });
    expect(res.ok).toBe(false);
  });
});

describe("platform/crypto", () => {
  test("hashes tokens and compares in constant time", () => {
    const tok = randomToken(24);
    expect(tok.length).toBeGreaterThan(20);
    const h1 = sha256Hex(tok);
    const h2 = sha256Hex(tok);
    expect(h1).toHaveLength(64);
    expect(constantTimeEqual(h1, h2)).toBe(true);
    expect(constantTimeEqual(h1, sha256Hex("other"))).toBe(false);
    expect(constantTimeEqual("", "")).toBe(false);
    expect(normalizeFingerprint("sha256//AbCdEf0123456789+/==")).toBe("AbCdEf0123456789+/==");
    expect(normalizeFingerprint("  AbCdEf0123456789+/==  ")).toBe("AbCdEf0123456789+/==");
    expect(buildWsUrl("hub.local:47600", "/node")).toBe("wss://hub.local:47600/node");
    expect(buildWsUrl("[::1]:47600", "/node/link/l1")).toBe("wss://[::1]:47600/node/link/l1");
    expect(buildWsUrl("https://hub.local:47600", "/node")).toBe("wss://hub.local:47600/node");
  });
});
