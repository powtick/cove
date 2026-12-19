// No real launchctl, security queries, local hc socket or terminal processes.
import { describe, expect, spyOn, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { HerdrCoreTerminalHost } from "../../../src/node/terminal-hosts/herdr-core/adapter.js";
import { auditSession, HC_PIPE_CHECK, hcSessionDecision } from "../../../src/node/terminal-hosts/herdr-core/doctor.js";
import { TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_UNAVAILABLE } from "../../../src/node/terminal-hosts/host.js";
import type { CommandRunner } from "../../../src/platform/process.js";
import type { ByteStreamDialer } from "../../../src/platform/socket.js";
import { HC_LAUNCHD_LABEL, HC_PROTOCOL_GENERATION, MIN_HC_VERSION, TERMINAL_HOST_RECONNECT_INITIAL_MS, TERMINAL_HOST_TIMEOUT_MS } from "../../../src/shared/constants.js";
import { FakeClock, FakeScheduler, flushMicrotasks } from "../helpers.js";
import { FakeByteTransport } from "./fake-bytes.js";

const uid = 501;
const gui = 100014;
const other = 108356;
const homeDir = "/home/test user";
const target = `gui/${uid}/${HC_LAUNCHD_LABEL}`;
const path = `${homeDir}/Library/LaunchAgents/${HC_LAUNCHD_LABEL}.plist`;
const idle = { pid: 10, holder: { pid: 11 }, live: 0, finished: 3 };
const replaced = { pid: 12, holder: { pid: 13 }, live: 0 };
const probe = { argv: ["/usr/bin/osascript", "-l", "JavaScript", "-e", expect.stringContaining("SecKeychainGetStatus")], no_parent: true, wait: true, rm: true };
const healthy = { name: "hc_gui_session", ok: true, login_keychain: { state: "readable" } };
const exited = { ended: true, reason: "exit", exit_code: 0 };

function listing(asid: number) {
  return `\ttype = pid
\tenvironment = {
\t\tasid = 99
\t}
\tsecurity context = {
\t\tuid = ${uid}
\t\tasid = ${asid}
\t}
`;
}

test("only the expected user's security context supplies the ASID", () => {
  expect(auditSession(listing(gui), uid)).toBe(gui);
  expect(auditSession(listing(gui), uid + 1)).toBeUndefined();
  expect(auditSession("uid = 501\nasid = 100014", uid)).toBeUndefined();
  expect(auditSession(listing(0), uid)).toBeUndefined();
  expect(auditSession(listing(0xffffffff), uid)).toBeUndefined();
  expect(auditSession(listing(gui).replace("100014", "100014x"), uid)).toBeUndefined();
});

test("the pure decision requires a known desktop, a mismatched process, no live terminals and --fix", () => {
  expect(hcSessionDecision(undefined, [other], 0, true)).toBe("no_desktop");
  expect(hcSessionDecision(gui, [undefined], 0, true)).toBe("unknown");
  expect(hcSessionDecision(gui, [gui, gui], 2, true)).toBe("ok");
  expect(hcSessionDecision(gui, [gui, other], 2, true)).toBe("busy");
  expect(hcSessionDecision(gui, [other], 0, false)).toBe("mismatch");
  expect(hcSessionDecision(gui, [other], 0, true)).toBe("restart");
});

function fixture(statuses: unknown[] = [idle, idle, replaced], closeOnRestart = true, wait: unknown = exited) {
  const scheduler = new FakeScheduler(new FakeClock());
  const dialer = new FakeByteTransport();
  const calls: string[] = [];
  const probes: unknown[] = [];
  const restarted = Promise.withResolvers<void>();
  const socketPath = "/test/hc.sock";
  const output = new Map([
    [`print gui/${uid}`, listing(gui)],
    ["print pid/10", listing(other)],
    ["print pid/11", listing(other)],
    [`print ${target}`, `\tpath = ${path}\n`],
    [`kickstart -p ${target}`, "12\n"],
    ["print pid/12", listing(gui)],
    ["print pid/13", listing(gui)],
  ]);
  const runner: CommandRunner = {
    async exec(program, args) {
      const key = args.join(" ");
      calls.push([program, ...args].join(" "));
      const text = output.get(key);
      return text === undefined ? { exitCode: 1, stdout: "", stderr: "private output" } : { exitCode: 0, stdout: text, stderr: "" };
    },
  };
  dialer.listen(socketPath, (stream) => {
    stream.onData((data) => {
      const { id, method, params } = JSON.parse(utf8Decode(data));
      calls.push(method);
      if (method === "terminal.run") probes.push(params);
      const result =
        method === "hello"
          ? { generation: HC_PROTOCOL_GENERATION, version: MIN_HC_VERSION, framed: false }
          : method === "server.status"
            ? statuses.shift()
            : method === "terminal.run"
              ? { address: "t1", state: "live", cols: 80, rows: 24, wait, output: "private output" }
              : { stopped: true };
      stream.write(utf8Encode(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`));
      if (method === "server.restart") {
        restarted.resolve();
        if (closeOnRestart) stream.close();
      }
    });
  });
  const options = { socketPath, runner, scheduler, dialer, platform: "darwin" as const };
  const host = new HerdrCoreTerminalHost({ ...options, launchd: { uid, homeDir } });
  const writes = () => calls.filter((call) => !call.startsWith("launchctl print ") && !call.startsWith("ps ") && !["hello", "server.status"].includes(call));
  return { host, calls, writes, output, options, restarted, probes };
}

describe("macOS hc doctor", () => {
  test("closing the host cancels a pending handshake on the separate diagnostic socket", async () => {
    const { host, options } = fixture();
    const hello = Promise.withResolvers<void>();
    options.dialer.listen(options.socketPath, (stream) => stream.onData(() => hello.resolve()));
    const checking = host.diagnose(false);
    await hello.promise;
    expect(options.scheduler.pendingCount()).toBe(1);
    host.close();
    expect(options.scheduler.pendingCount()).toBe(0);
    expect((await checking)?.ok).toBe(false);
  });

  test("registration requires the owner's loaded plist even when hc is reachable", async () => {
    const { host, output, options, calls } = fixture();
    expect(await new HerdrCoreTerminalHost(options).registrationError()).toBeUndefined();
    expect(calls).toBeEmpty();
    expect(await host.registrationError()).toBeUndefined();
    output.delete(`print ${target}`);
    const missing = await host.registrationError();
    expect(missing).toEqual({ name: "hc_service_not_registered", action: expect.stringContaining("cove node service install") });
    output.set(`print ${target}`, "path = /foreign/com.cove.hc.plist");
    expect(await host.registrationError()).toEqual(missing);
    expect(calls).toEqual(Array(3).fill(`launchctl print ${target}`));
  });

  test("a matching desktop runs a non-interactive metadata probe in hc, a non-launchd host has no check", async () => {
    const { host, output, probes, calls, options } = fixture();
    expect(await new HerdrCoreTerminalHost(options).diagnose(true)).toBeUndefined();
    expect(calls).toBeEmpty();
    output.set("print pid/10", listing(gui));
    output.set("print pid/11", listing(gui));
    expect(await host.diagnose(false)).toEqual(healthy);
    expect(probes).toEqual([probe]);
    expect(JSON.stringify(probes)).toContain("SecKeychainSetUserInteractionAllowed(false)");
    expect(JSON.stringify(probes)).toContain("kSecUnlockStateStatus");
    expect(JSON.stringify(probes)).toContain("kSecReadPermStatus");
    expect(JSON.stringify(probes)).not.toContain("SecItem");
  });

  test("a regular check reads the existing socket and reports how to repair a mismatch", async () => {
    const { host, writes } = fixture();
    const row = await host.diagnose(false);
    expect(row).toMatchObject({ ok: false, name: "hc_gui_session" });
    expect(row?.reason).toContain("hc_gui_session_mismatch");
    expect(row?.reason).toContain("cove doctor --fix");
    expect(writes()).toBeEmpty();
  });

  test("a matching session with an unreadable login keychain cannot be fixed by restarting hc", async () => {
    const { host, writes } = fixture([replaced], true, { ...exited, exit_code: 36 });
    const row = await host.diagnose(true);
    expect(row).toMatchObject({ ok: false, login_keychain: { state: "unreadable", action: expect.stringContaining("Keychain Access") } });
    expect(row?.reason).toMatch(/^hc_keychain_unreadable.*cove doctor/);
    expect(writes()).toEqual(["terminal.run"]);
  });

  test("missing, timed-out, signaled and failed probes do not claim access or expose output", async () => {
    for (const wait of [null, { ...exited, ended: false }, { ...exited, reason: "timeout" }, { ...exited, signal: 9 }, { ...exited, exit_code: 1 }]) {
      const { host, probes } = fixture([replaced], true, wait);
      const row = await host.diagnose(false);
      expect(row).toMatchObject({ ok: false, login_keychain: { state: "unverified" } });
      expect(JSON.stringify(row)).not.toContain("private output");
      expect(probes).toEqual([probe]);
    }
  });

  test("the keychain probe starts the lazy holder and checks its login session", async () => {
    const { host, output, probes } = fixture([{ ...idle, holder: null }, idle]);
    output.set("print pid/10", listing(gui));
    const row = await host.diagnose(false);
    expect(row?.reason).toContain("hc_gui_session_mismatch");
    expect(probes).toEqual([probe]);
  });

  test("repair needs a successful keychain probe on the new holder", async () => {
    const { host, probes } = fixture([idle, idle, replaced], true, { ...exited, exit_code: 36 });
    expect(await host.diagnose(true)).toMatchObject({ ok: false, reason: expect.stringContaining("hc_keychain_unreadable") });
    expect(probes).toEqual([probe]);
  });

  test("fix verifies the new socket's core and current holder in the desktop session", async () => {
    const { host, calls, writes } = fixture();
    expect(await host.diagnose(true)).toEqual({ ...healthy, reason: "repaired" });
    expect(writes()).toEqual(["server.restart", `launchctl kickstart -p ${target}`, "terminal.run"]);
    expect(calls.filter((call) => call === "hello")).toHaveLength(2);
    expect(calls).toContain("launchctl print pid/12");
    expect(calls).toContain("launchctl print pid/13");
  });

  test("a GUI core that adopted the SSH holder is not a repair", async () => {
    const { host, writes, output } = fixture([idle, idle, { ...replaced, holder: idle.holder }]);
    output.set("print pid/10", listing(gui));
    const result = await host.diagnose(true);
    expect(result?.ok).toBe(false);
    expect(result?.reason).toContain("hc_gui_session_mismatch");
    expect(result?.reason).toContain("holder");
    expect(writes()).toEqual(["server.restart", `launchctl kickstart -p ${target}`]);
  });

  test("fix lets the idle holder exit before kickstart and asks hc to create its lazy replacement", async () => {
    const { host, writes, output, restarted, options, probes } = fixture([idle, idle, { ...replaced, holder: null }, replaced]);
    output.set("-p 11 -o pid=", " 11\n");
    const checking = host.diagnose(true);
    await restarted.promise;
    await flushMicrotasks();
    expect(writes()).toEqual(["server.restart"]);
    output.delete("-p 11 -o pid=");
    await options.scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
    expect(await checking).toEqual({ ...healthy, reason: "repaired" });
    expect(writes()).toEqual(["server.restart", `launchctl kickstart -p ${target}`, "terminal.run"]);
    expect(probes).toEqual([probe]);
    expect(options.scheduler.pendingCount()).toBe(0);
  });

  test("a holder that outlasts the grace period cannot leave hc stopped or force a repair", async () => {
    const { host, writes, output, restarted, options } = fixture([idle, idle, { ...replaced, holder: idle.holder }]);
    output.set("-p 11 -o pid=", "11");
    const checking = host.diagnose(true);
    await restarted.promise;
    await flushMicrotasks();
    await options.scheduler.advanceBy(TERMINAL_HOST_TIMEOUT_MS);
    const result = await checking;
    expect(result?.ok).toBe(false);
    expect(result?.reason).toMatch(/^hc_gui_session_mismatch\b/);
    expect(result?.reason).toContain("holder");
    expect(writes()).toEqual(["server.restart", `launchctl kickstart -p ${target}`]);
    expect(options.scheduler.pendingCount()).toBe(0);
  });

  test("kickstart may return before the new socket is listening", async () => {
    const { host, options, restarted, writes } = fixture();
    const checking = host.diagnose(true);
    await restarted.promise;
    const refused = Promise.withResolvers<void>();
    const dial = spyOn(options.dialer, "dial").mockImplementationOnce(async () => {
      refused.resolve();
      throw Object.assign(new Error("not listening"), { code: "ENOENT" });
    });
    await refused.promise;
    await flushMicrotasks();
    expect(options.scheduler.pendingCount()).toBe(1);
    await options.scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
    expect(await checking).toMatchObject({ ok: true, reason: "repaired" });
    expect(dial).toHaveBeenCalledTimes(2);
    expect(writes()).toEqual(["server.restart", `launchctl kickstart -p ${target}`, "terminal.run"]);
    dial.mockRestore();
  });

  test("no repair without evidence from the expected core and a verifiable current holder", async () => {
    for (const post of [idle, { pid: 12, live: 0 }, { ...replaced, holder: { pid: 99 } }, { ...replaced, holder: null, live: 1 }]) {
      const { host, probes } = fixture([idle, idle, post]);
      const result = await host.diagnose(true);
      expect(result?.ok).toBe(false);
      expect(result?.reason).toContain("hc_gui_session_unavailable");
      expect(probes).toBeEmpty();
    }
    const empty = { ...replaced, holder: null };
    for (const post of [empty, idle]) {
      const { host, probes } = fixture([idle, idle, empty, post]);
      expect((await host.diagnose(true))?.reason).toContain("hc_gui_session_unavailable");
      expect(probes).toEqual([probe]);
    }
  });

  test("a live terminal anywhere in hc blocks repair, including one started during the check", async () => {
    const busy = { ...idle, live: 1 };
    for (const input of [[busy], [idle, busy]]) {
      const { host, writes } = fixture(input);
      expect((await host.diagnose(true))?.reason).toContain("Close all live hc terminals");
      expect(writes()).toBeEmpty();
    }
  });

  test("unknown status, changed PID or broken evidence never authorizes a restart", async () => {
    for (const statuses of [[{ pid: 10 }], [{ ...idle, live: "0" }], [idle, {}], [idle, { ...idle, pid: 20 }], [idle, { ...idle, holder: { pid: 22 } }]]) {
      const { host, writes } = fixture(statuses);
      expect((await host.diagnose(true))?.ok).toBe(false);
      expect(writes()).toBeEmpty();
    }
    for (const key of [`print gui/${uid}`, "print pid/10", "print pid/11", `print ${target}`]) {
      const { host, writes, output } = fixture();
      output.delete(key);
      const result = await host.diagnose(true);
      expect(result?.reason).toContain("hc_gui_session_unavailable");
      expect(result?.reason).not.toContain("private output");
      expect(writes()).toBeEmpty();
    }
  });

  test("a matching label loaded from another plist cannot authorize a handoff", async () => {
    const { host, output, options, writes } = fixture();
    output.set(`print ${target}`, "path = /foreign/com.cove.hc.plist");
    expect((await host.diagnose(true))?.ok).toBe(false);
    options.dialer.stop(options.socketPath);
    await expect(host.list()).rejects.toThrow();
    expect(writes()).toBeEmpty();
    host.close();
  });

  test("diagnosis never auto-starts a missing core, ordinary startup uses the registered job", async () => {
    const { host, options, writes } = fixture();
    options.dialer.stop(options.socketPath);
    expect((await host.diagnose(true))?.ok).toBe(false);
    expect(writes()).toBeEmpty();
    await expect(host.list()).rejects.toThrow();
    expect(writes()).toEqual([`launchctl kickstart ${target}`]);
    host.close();
  });

  test("a restart that did not close the connection is never forcibly killed", async () => {
    const { host, options, writes, restarted } = fixture([idle, idle], false);
    const result = host.diagnose(true);
    await restarted.promise;
    await flushMicrotasks();
    expect(options.scheduler.pendingCount()).toBe(1);
    await options.scheduler.advanceBy(TERMINAL_HOST_TIMEOUT_MS);
    expect((await result)?.ok).toBe(false);
    expect(writes()).toEqual(["server.restart"]);
  });

  test("a launch failure or a new process outside the desktop cannot report a repair", async () => {
    for (const key of [`kickstart -p ${target}`, "print pid/12"]) {
      const { host, output } = fixture();
      output.set(key, listing(other));
      expect((await host.diagnose(true))?.ok).toBe(false);
    }
  });
});

describe("Windows hc pipe doctor", () => {
  const socketPath = "\\\\.\\pipe\\herdr-core-test-default.sock";

  function windowsHost(dialer: ByteStreamDialer) {
    return new HerdrCoreTerminalHost({ socketPath, dialer, scheduler: new FakeScheduler(new FakeClock()), platform: "win32" });
  }

  test("an access-denied pipe reports its own reason and suggestion", async () => {
    const host = windowsHost({
      async dial() {
        throw Object.assign(new Error("Failed to connect"), { code: "ECONNREFUSED" });
      },
    });
    try {
      const check = await host.diagnose(false);
      expect(check).toMatchObject({ name: HC_PIPE_CHECK, ok: false });
      expect(check?.reason).toContain(TERMINAL_HOST_ACCESS_DENIED);
      expect(check?.reason).toContain("higher privileges");
      expect(check?.reason).toContain("normal terminal");
    } finally {
      host.close();
    }
  });

  test("a missing pipe stays unavailable and a reachable pipe is ok", async () => {
    const transport = new FakeByteTransport();
    const host = windowsHost(transport);
    try {
      const missing = await host.diagnose(false);
      expect(missing).toMatchObject({ name: HC_PIPE_CHECK, ok: false });
      expect(missing?.reason).toContain(TERMINAL_HOST_UNAVAILABLE);
      transport.listen(socketPath, () => undefined);
      expect(await host.diagnose(false)).toEqual({ name: HC_PIPE_CHECK, ok: true });
      host.close();
      expect(await host.diagnose(false)).toBeUndefined();
    } finally {
      host.close();
    }
  });
});
