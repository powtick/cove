import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runHubAdminCommand, waitForReleaseCheck } from "../../../src/hub/admin/cli.js";
import { type AdminRequest, AdminRequestSchema } from "../../../src/hub/admin/protocol.js";
import { terminalQr } from "../../../src/hub/admin/qr.js";
import { hubPaths } from "../../../src/hub/boot/layout.js";
import { connectLink } from "../../../src/ops/index.js";
import { listenUnixRpc } from "../../../src/platform/unix-rpc.js";
import { CLI_WAIT_POLL_INTERVAL_MS, RELEASE_CHECK_WAIT_MS } from "../../../src/shared/constants.js";
import { FakeClock, FakeScheduler, flushMicrotasks } from "../../node/helpers.js";

const target = { hub_id: "hub", addrs: ["hub.example:47600"], fingerprint: Buffer.alloc(32).toString("base64") };

async function withAdmin(handle: (text: string) => unknown, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "cove-cli-admin-"));
  const local = await listenUnixRpc(hubPaths(dir).adminSocket, async (text) => handle(text));
  try {
    await run(dir);
  } finally {
    await local.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

test("Docker setup reads the recovery passphrase from the environment, offers a separate join code and never joins the container", async () => {
  const recovery = "fixture recovery phrase";
  const joinCode = "fixture-one-use-code";
  const link = connectLink({ ...target, code: "fixture-pairing-code" });
  const requests: AdminRequest[] = [];
  await withAdmin(
    (text) => {
      const request = AdminRequestSchema.parse(JSON.parse(text));
      requests.push(request);
      return {
        ok: true,
        value:
          request.op === "status"
            ? { ...target, local_addr: "127.0.0.1:47600", version: "1.0.0", install: "docker", setup_done: false, online_nodes: 0 }
            : { hub_id: target.hub_id, already: false, link, join_token: joinCode },
      };
    },
    async (dir) => {
      const home = { dataDir: dir, nodeDir: join(dir, "node"), inherited: { COVE_TEST_RECOVERY: recovery, COVE_SETUP_USER: "host-owner" } };
      const out: string[] = [];
      let joins = 0;
      const control = { version: "1.0.0", out: (line: string) => out.push(line), isTTY: false, joinLocal: async () => ++joins > 0 };
      const args = ["setup", "--domain", "Cove", "--recovery", "passphrase", "--passphrase-env", "COVE_TEST_RECOVERY", "--join-local", "--json"];
      expect(await runHubAdminCommand(args, home, control)).toBe(0);
      expect(joins).toBe(0);
      expect(requests[1]).toMatchObject({
        op: "setup",
        params: { initial: { domain_name: "Cove", system_user: "host-owner", recovery: { method: "passphrase", passphrase: recovery } } },
      });
      expect(requests[1]).toMatchObject({ params: { initial: { device: { name: expect.any(String), platform: expect.any(String) } } } });
      expect(out).toHaveLength(1);
      const result = JSON.parse(out[0] ?? "");
      expect(result).toMatchObject({ link, node_join: "manual", join_token: joinCode });
      expect(result.install_command).toContain("/install.sh | sh");
      expect(result.install_command).not.toContain(joinCode);
      expect(result.join_command).toContain("cove node join --token-stdin");
      expect(result.join_command).not.toContain(joinCode);
      expect(out[0]).not.toContain(recovery);

      // The old sign-in flags are gone: an unknown flag is refused without echoing its value.
      const inline = "--password=do-not-print-me";
      expect(await runHubAdminCommand(["setup", "--json", inline], home, control)).toBe(2);
      expect(out[1]).not.toContain(inline);
      expect(requests).toHaveLength(2);
    },
  );
});

test("pair before the domain exists is refused and names the command that sets it up", async () => {
  await withAdmin(
    (text) => {
      const request = AdminRequestSchema.parse(JSON.parse(text));
      return request.op === "create_pairing" ? { ok: false, error: "setup_not_done" } : { ok: true, value: {} };
    },
    async (dir) => {
      const home = { dataDir: dir, nodeDir: join(dir, "node"), inherited: {} };
      const out: string[] = [];
      const err: string[] = [];
      const control = { version: "1.0.0", out: (line: string) => out.push(line), err: (line: string) => err.push(line), isTTY: false };
      expect(await runHubAdminCommand(["pair"], home, control)).toBe(3);
      expect(out).toEqual([]);
      expect(err.join("\n")).toContain("setup_not_done");
      expect(err.join("\n")).toContain("Run cove hub setup first.");
    },
  );
});

test("status prints a link without a code; pair prints a one-use pairing link", async () => {
  const link = connectLink(target);
  const pairing = connectLink({ ...target, code: "fixture-pairing-code" });
  await withAdmin(
    (text) => {
      const request = AdminRequestSchema.parse(JSON.parse(text));
      return request.op === "status"
        ? { ok: true, value: { ...target, local_addr: "127.0.0.1:47600", version: "1.0.0", install: "direct", setup_done: true, online_nodes: 1, link } }
        : { ok: true, value: { link: pairing, expires_at: "2026-12-07T09:10:00.000Z" } };
    },
    async (dir) => {
      const home = { dataDir: dir, nodeDir: join(dir, "node"), inherited: {} };
      const out: string[] = [];
      const control = { version: "1.0.0", out: (line: string) => out.push(line), isTTY: true };
      // --json gives JSON only, even on a terminal.
      expect(await runHubAdminCommand(["status", "--json"], home, control)).toBe(0);
      expect(JSON.parse(out[0] ?? "").link).toBe(link);
      expect(out[0]).not.toContain("code=");
      expect(await runHubAdminCommand(["pair", "--json"], home, control)).toBe(0);
      expect(JSON.parse(out[1] ?? "")).toEqual({ link: pairing, expires_at: "2026-12-07T09:10:00.000Z" });
    },
  );
});

test("a fresh Docker hub prints the host installer and defers the phone QR until the host has reported", async () => {
  const local = "127.0.0.1:47600";
  const bootstrap = { ...target, addrs: [local] };
  await withAdmin(
    (text) =>
      AdminRequestSchema.parse(JSON.parse(text)).op === "status"
        ? { ok: true, value: { ...bootstrap, local_addr: local, version: "1.0.0", install: "docker", setup_done: false, online_nodes: 0 } }
        : { ok: true, value: { hub_id: target.hub_id, already: false, link: connectLink({ ...bootstrap, code: "one-use" }), recovery_key: "save-once", join_token: "host-code" } },
    async (dir) => {
      const out: string[] = [];
      const home = { dataDir: dir, nodeDir: join(dir, "node"), inherited: {} };
      expect(await runHubAdminCommand(["setup", "--domain", "Cove"], home, { version: "1.0.0", out: (line) => out.push(line), isTTY: true })).toBe(0);
      expect(out[0]).toContain("cove hub pair");
      expect(out[0]).toContain("https://" + local + "/install.sh");
      expect(out[0]).toContain("save-once");
      expect(out[0]).toContain("host-code");
      expect(out[0]).not.toContain("Pairing link:");
      expect(out[0]).not.toContain("\x1b[");
    },
  );
});

/** The status a pairing hub answers with, and a fixed pairing link. */
const pairing = connectLink({ ...target, code: "cvt_fixture-pairing-code" });
const pairReply = (text: string) => {
  const request = AdminRequestSchema.parse(JSON.parse(text));
  return request.op === "status"
    ? { ok: true, value: { ...target, local_addr: "127.0.0.1:47600", version: "1.0.0", install: "docker", setup_done: false, online_nodes: 0 } }
    : request.op === "setup"
      ? { ok: true, value: { hub_id: target.hub_id, already: false, link: pairing, join_token: "fixture-join-code" } }
      : { ok: true, value: { link: pairing, expires_at: "2026-12-07T09:10:00.000Z" } };
};

test("on a terminal, pair and the first setup draw the QR code with the link right under it; in a pipe only the link", async () => {
  await withAdmin(pairReply, async (dir) => {
    const home = { dataDir: dir, nodeDir: join(dir, "node"), inherited: {} };
    const run = async (args: string[], isTTY: boolean): Promise<string[]> => {
      const out: string[] = [];
      expect(await runHubAdminCommand(args, home, { version: "1.0.0", out: (line) => out.push(line), isTTY })).toBe(0);
      expect(out).toHaveLength(1);
      return (out[0] ?? "").trimEnd().split("\n");
    };
    const qr = terminalQr(pairing);

    const paired = await run(["pair"], true);
    expect(paired.slice(0, qr.length)).toEqual(qr);
    expect(paired.slice(qr.length)).toEqual(["Pairing link (one use): " + pairing, "Expires at: 2026-12-07T09:10:00.000Z"]);

    const setUp = await run(["setup", "--domain", "Cove"], true);
    expect(setUp.slice(0, qr.length)).toEqual(qr);
    expect(setUp[qr.length]).toBe("Pairing link: " + pairing);
    // The node join code goes to a terminal on another device, never to a camera: no second QR code.
    expect(setUp.slice(qr.length + 1).join("\n")).not.toContain("\x1b[");
    expect(setUp.slice(qr.length + 1).join("\n")).toContain("Node join code (one use): fixture-join-code");

    for (const args of [["pair"], ["setup", "--domain", "Cove"]]) {
      const piped = await run(args, false);
      expect(piped[0]).toStartWith("Pairing link");
      expect(piped[0]).toEndWith(pairing);
      expect(piped.join("\n")).not.toContain("\x1b[");
    }
  });
});

test.each([
  ["direct", "The hub's device already has a node."],
  ["docker", "The host node is already connected."],
])("setup on an existing %s hub prints the plain link and identifies the joined node", async (install, message) => {
  const link = connectLink(target);
  await withAdmin(
    (text) =>
      AdminRequestSchema.parse(JSON.parse(text)).op === "status"
        ? { ok: true, value: { ...target, local_addr: "127.0.0.1:47600", version: "1.0.0", install, setup_done: true, online_nodes: 1, link } }
        : { ok: true, value: { hub_id: target.hub_id, already: true, link } },
    async (dir) => {
      const out: string[] = [];
      const home = { dataDir: dir, nodeDir: join(dir, "node"), inherited: {} };
      expect(await runHubAdminCommand(["setup"], home, { version: "1.0.0", out: (line) => out.push(line), isTTY: true })).toBe(0);
      expect(out).toEqual(["Link: " + link + "\n" + message + "\n"]);
      expect(await runHubAdminCommand(["setup", "--json"], home, { version: "1.0.0", out: (line) => out.push(line), isTTY: true })).toBe(0);
      expect(JSON.parse(out[1] ?? "").node_join).toBe("already_joined");
    },
  );
});

test("local upgrade and staging reach the admin socket with or without a session", async () => {
  const bundle = ["--bundle", "/fixture/1.2.3"];
  for (const args of [[], bundle, [...bundle, "--stage-only"]]) {
    for (const inherited of [{}, { ABP_SESSION_ID: "agent-session" }] as const) {
      const output: string[] = [];
      const code = await runHubAdminCommand(
        ["upgrade", ...args, "--json"],
        { dataDir: "/fixture/hub", nodeDir: "/fixture/node", inherited },
        { version: "1.0.0", out: (line) => output.push(line), isTTY: false },
      );
      expect(code).toBe(5);
      expect(JSON.parse(output.join(""))).toMatchObject({ ok: false, error: "host_unreachable" });
    }
  }
});

test("release-token refuses command-line secrets before reading stdin", async () => {
  const output: string[] = [];
  const control = { version: "1.0.0", out: (line: string) => output.push(line), isTTY: false };
  const home = { dataDir: "/fixture/hub", nodeDir: "/fixture/node", inherited: {} };
  const secret = "do-not-echo-this";
  expect(await runHubAdminCommand(["release-token", "--token", secret, "--json"], home, control)).toBe(2);
  expect(JSON.parse(output[0] ?? "")).toMatchObject({ ok: false, error: "invalid_params" });
  expect(output.join("")).not.toContain(secret);
});

test("release-token ignores the old error until the fresh check finishes, then cancels its deadline", async () => {
  const scheduler = new FakeScheduler(new FakeClock());
  const stale = { name: "release_check_failed", reason: "unauthorized" } as const;
  let reads = 0;
  const done = waitForReleaseCheck(
    async () => ({
      ok: true,
      value: { release: ++reads === 1 ? { checking: true, check_error: stale } : { checking: false } },
    }),
    scheduler,
  );
  await flushMicrotasks();
  expect(reads).toBe(1);
  await scheduler.advanceBy(CLI_WAIT_POLL_INTERVAL_MS);
  expect(await done).toEqual({ ok: true, value: undefined });
  expect(reads).toBe(2);
  expect(scheduler.pendingCount()).toBe(0);
});

test("a release check deadline also bounds an outstanding status request", async () => {
  const scheduler = new FakeScheduler(new FakeClock());
  const pending = Promise.withResolvers<never>();
  const done = waitForReleaseCheck(() => pending.promise, scheduler);
  await scheduler.advanceBy(RELEASE_CHECK_WAIT_MS);
  expect(await done).toEqual({ ok: false, error: "release_check_failed", data: { reason: "network" } });
  expect(scheduler.pendingCount()).toBe(0);
});

test("release-token on stdin reports a saved token and the check outcome in both output modes", async () => {
  const secret = "not-in-argv-or-output";
  let reason: string | undefined;
  let saves = 0;
  await withAdmin(
    (text) => {
      const request = AdminRequestSchema.parse(JSON.parse(text));
      if (request.op === "release_token") {
        if (request.params.token !== secret) return { ok: false, error: "invalid_params" };
        saves++;
        return { ok: true, value: { saved: true } };
      }
      const release = { checking: false, ...(reason && { check_error: { name: "release_check_failed", reason } }) };
      return { ok: true, value: { ...target, local_addr: "127.0.0.1:47600", version: "1.0.0", install: "direct", setup_done: true, online_nodes: 0, release } };
    },
    async (dir) => {
      const run = async (json: boolean, sessionId?: string) => {
        const entry = join(import.meta.dir, "../../../src/cli.ts");
        const proc = Bun.spawn([process.execPath, "--conditions=source", entry, "hub", "release-token", "--data", dir, ...(json ? ["--json"] : [])], {
          env: { HOME: dir, ...(sessionId && { ABP_SESSION_ID: sessionId }) },
          stdin: Buffer.from(secret + "\r\n"),
          stdout: "pipe",
          stderr: "pipe",
        });
        const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
        expect(stdout + stderr).not.toContain(secret);
        expect(code).toBe(reason ? 5 : 0);
        return json ? JSON.parse(stdout) : stderr;
      };
      expect(await run(true)).toEqual({ saved: true });
      expect(await run(true, "agent-session")).toEqual({ saved: true });
      for (reason of ["unauthorized", "not_found", "network"]) {
        expect(await run(true)).toMatchObject({ ok: false, error: "release_check_failed", data: { reason } });
      }
      reason = "unauthorized";
      const text = await run(false);
      expect(text).toContain("release_check_failed");
      expect(text).toContain(reason);
      expect(saves).toBe(6);
    },
  );
});
