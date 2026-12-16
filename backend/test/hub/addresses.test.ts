import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FrameDecoder, parsePacket } from "@agent-bridge/wire";
import { runHubAdminCommand } from "../../src/hub/admin/cli.js";
import { AddressLimiter } from "../../src/hub/auth/limiter.js";
import { issueCode } from "../../src/hub/auth/one-time.js";
import { prepareAddresses } from "../../src/hub/boot/addresses.js";
import { addressesOf, discoversInterfaces, resolveHubConfig } from "../../src/hub/boot/config.js";
import { hubPaths } from "../../src/hub/boot/layout.js";
import { startHub } from "../../src/hub/boot/start.js";
import { insertSettings } from "../../src/hub/db/repos/settings.js";
import { initialSettings } from "../../src/hub/domain/settings.js";
import { authenticateNode } from "../../src/hub/nodes/authenticate.js";
import { enrollNode } from "../../src/hub/nodes/enroll.js";
import { OnlineNode } from "../../src/hub/nodes/registry.js";
import { type HubToNode, HubToNodeSchema, NodeToHubSchema } from "../../src/ops/node-control.js";
import { networkHosts, watchNetwork } from "../../src/platform/network.js";
import type { CommandRunner } from "../../src/platform/process.js";
import { callUnixRpc } from "../../src/platform/unix-rpc.js";
import { HUB_ADDRESS_INTERVAL_MS, JOIN_CODE_TTL_MS, NODE_PROTOCOL_MAX, NODE_PROTOCOL_MIN, TAILSCALE_STATUS_TIMEOUT_MS } from "../../src/shared/constants.js";
import { readProcessEnv } from "../../src/shared/env.js";
import { noopLogger } from "../../src/shared/log.js";
import { openSchemaDatabase } from "../db/database.js";
import { FakeScheduler } from "./support/fakes.js";

const listen = { hostname: "0.0.0.0", port: 47600 };
const vpn = "100.101.102.103";
const lan = "192.168.1.20";
const v6 = "fd7a:115c:a1e0::1";
const address = (ip: string) => ({ address: ip, internal: false });
const noCommands: CommandRunner = {
  exec: async () => {
    throw new Error("unexpected command");
  },
};
const output = (stdout: string) => ({ stdout, stderr: "", exitCode: 0 });

test("LAN, VPN and IPv6 unicast survive filtering and only the local MagicDNS name is advertised", async () => {
  const calls: string[] = [];
  const runner: CommandRunner = {
    async exec(program, args, options) {
      calls.push(program);
      expect(args).toEqual(["status", "--json", "--peers=false"]);
      expect(options?.timeoutMs).toBe(TAILSCALE_STATUS_TIMEOUT_MS);
      if (program === "tailscale") return { ...output(""), exitCode: 127, notFound: true };
      return output(JSON.stringify({ BackendState: "Running", Self: { DNSName: "Home.Example.ts.net.", TailscaleIPs: [vpn] }, Peer: { another: { DNSName: "peer.example.ts.net." } } }));
    },
  };
  const hosts = await networkHosts(
    runner,
    {
      en0: [address(lan), address("2001:db8::2"), address("fe80::1"), address("169.254.1.1")],
      utun: [address(vpn), address(v6), address(lan)],
      lo: [address("::1"), address("127.0.0.1"), address("0.0.0.0"), address("ff02::1"), address("224.0.0.1"), { address: "10.0.0.1", internal: true }],
    },
    "darwin",
  );
  expect(calls).toEqual(["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]);
  expect(hosts).toEqual([lan, "2001:db8::2", vpn, v6, "home.example.ts.net"]);
  expect(addressesOf({ listen, addrs: [] }, hosts)).toEqual([lan + ":47600", vpn + ":47600", "home.example.ts.net:47600"]);
  expect(addressesOf({ listen: { ...listen, hostname: "::" }, addrs: [] }, hosts)).toContain("[" + v6 + "]:47600");
});

test("an absent CLI, disabled or stale MagicDNS and malformed output never remove interface addresses", async () => {
  const interfaces = { vpn: [address(vpn)] };
  expect(await networkHosts(noCommands, interfaces, "linux")).toEqual([vpn]);
  const Self = { DNSName: "home.example.ts.net.", TailscaleIPs: [vpn] };
  for (const result of [
    "not JSON",
    { BackendState: "Stopped", Self },
    { BackendState: "Running", Self, CurrentTailnet: { MagicDNSEnabled: false } },
    { BackendState: "Running", Self: { ...Self, TailscaleIPs: ["100.88.0.2"] } },
    { BackendState: "Running", Self: { ...Self, DNSName: "bad/name" } },
  ]) {
    const runner = { exec: async () => output(typeof result === "string" ? result : JSON.stringify(result)) };
    expect(await networkHosts(runner, interfaces, "linux")).toEqual([vpn]);
  }
});

test("discovery skips container and VM networks by name while preserving LAN bridges, VPNs and explicit addresses", async () => {
  const hosts = await networkHosts(
    noCommands,
    {
      eth0: [address("10.37.120.35")],
      "br-1a2b3c4d5e6f": [address("172.19.0.1"), address("fd00::1")],
      docker0: [address("172.17.0.1")],
      "br-abc001234567": [address("172.18.0.1")],
      "br-1234567890ab": [address("172.20.0.1")],
      docker_gwbridge: [address("172.21.0.1")],
      veth801abc2: [address("10.0.0.5")],
      VETHabc: [address("10.0.0.6")],
      virbr0: [address("192.168.122.1")],
      "virbr0-nic": [address("192.168.122.2")],
      cni0: [address("10.42.0.1")],
      "cni-podman0": [address("10.89.0.1")],
      podman0: [address("10.88.0.1")],
      lxcbr0: [address("10.0.3.1")],
      lxdbr0: [address("10.0.4.1")],
      vboxnet0: [address("192.168.56.1")],
      vmnet8: [address("192.168.64.1")],
      vmenet0: [address("192.168.64.2")],
      "br-lan": [address("172.19.0.35")],
      br0: [address(lan)],
      bridge101: [address("192.168.101.1")],
      wg0: [address("172.17.1.1")],
      tun0: [address("10.8.0.1")],
      tailscale0: [address(vpn), address(v6)],
    },
    "linux",
  );
  expect(hosts).toEqual(["10.37.120.35", "172.19.0.35", lan, "192.168.101.1", "172.17.1.1", "10.8.0.1", vpn, v6]);
  const explicit = "172.17.0.1:47600";
  const env = readProcessEnv({ COVE_HUB_ADDRS: explicit });
  const parsed = resolveHubConfig([{ addrs: env.hub.addrs, database_url: "postgres://db.invalid/cove" }]);
  if (!parsed.ok) throw new Error(parsed.error);
  expect(addressesOf(parsed.config, hosts)).toEqual([explicit]);
});

test("auto appends the discovered hosts after explicit addresses and respects a specific bind", () => {
  const env = readProcessEnv({ COVE_HUB_ADDRS: "auto, hub.example:443,192.168.1.20:47600" });
  const parsed = resolveHubConfig([{ addrs: env.hub.addrs, database_url: "postgres://db.invalid/cove" }]);
  if (!parsed.ok) throw new Error(parsed.error);
  expect(addressesOf(parsed.config, [lan, vpn])).toEqual(["hub.example:443", lan + ":47600", vpn + ":47600"]);
  expect(addressesOf(parsed.config, [])).toEqual(["hub.example:443", lan + ":47600"]);
  expect(discoversInterfaces({ listen, addrs: ["hub.example:443"] })).toBe(false);
  const specific = { listen: { ...listen, hostname: "127.0.0.1" }, addrs: ["hub.example:443", "auto"] };
  expect(discoversInterfaces(specific)).toBe(false);
  expect(addressesOf(specific, [vpn])).toEqual(["hub.example:443", "127.0.0.1:47600"]);
});

test("a temporary loss of all interfaces and a late sample during shutdown do not overwrite known routes", async () => {
  let now = 0;
  const scheduler = new FakeScheduler(() => now);
  const sample = Promise.withResolvers<string[]>();
  let reads = 0;
  const sent: string[][] = [];
  const monitor = watchNetwork({
    scheduler,
    initial: [lan],
    read: () => [[], [lan, lan], sample.promise][reads++] ?? [],
    publish: async (addrs) => {
      sent.push(addrs);
    },
    onError: () => {
      throw new Error("unexpected failure");
    },
  });
  function tick() {
    now += HUB_ADDRESS_INTERVAL_MS;
    scheduler.runDue();
  }
  tick();
  await monitor.idle();
  tick();
  await monitor.idle();
  tick();
  tick();
  const stopped = monitor.stop();
  sample.resolve([vpn]);
  await stopped;
  tick();
  expect(reads).toBe(3);
  expect(sent).toEqual([]);
});

async function addressHub(cleanup: AsyncDisposableStack, install: "docker" | "direct", addrs: string[] = []) {
  const { db } = cleanup.use(await openSchemaDatabase());
  const dir = await mkdtemp(join(tmpdir(), "cove-address-"));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  const paths = hubPaths(dir);
  await writeFile(paths.cert, "fixture-cert");
  await writeFile(paths.key, "fixture-key");
  let now = Date.parse("2026-12-13T00:00:00Z");
  const scheduler = new FakeScheduler(() => now);
  if (install === "direct") await db.transaction((tx) => insertSettings(tx, initialSettings({ name: "Home", backup_path: paths.backups, recovery: "random" }), new Date(now)));
  let hosts = [lan];
  let id = 0;
  let seed = 0;
  const fingerprint = Buffer.alloc(32, 1).toString("base64");
  const config = { listen: { ...listen, port: 0 }, modules: [], database_url: "postgres://db.invalid/cove", addrs };
  const run = await startHub(
    { dataDir: dir, config, version: "1.0.0", install, env: {}, log: noopLogger },
    {
      clock: { now: () => new Date(now) },
      scheduler,
      newId: () => "0190a8f0-0000-7000-b000-" + String(++id).padStart(12, "0"),
      randomBytes: (n) => new Uint8Array(n).fill(++seed),
      runner: noCommands,
      listen: () => ({ port: 8111, stop: async () => undefined }),
      openDatabase: () => ({ query: db.query.bind(db), script: db.script.bind(db), transaction: db.transaction.bind(db), connection: db.connection.bind(db), close: async () => undefined }),
      readNetworkHosts: () => {
        if (install === "docker") throw new Error("container interfaces must stay private");
        return hosts;
      },
      fingerprintOf: () => fingerprint,
      dirWritable: async () => true,
      localOffset: () => 0,
    },
  );
  cleanup.defer(run.stop);
  function changeNetwork(next: string[]) {
    hosts = next;
    now += HUB_ADDRESS_INTERVAL_MS;
    scheduler.runDue();
  }
  return { run, db, config, scheduler, changeNetwork, fingerprint };
}

test("the bound port follows network changes to both node control and the domain subscriber", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { run, changeNetwork, fingerprint } = await addressHub(cleanup, "direct");
  expect(run.hub.addrs).toEqual([lan + ":8111"]);
  const nodeFrames: unknown[] = [];
  run.app.registry.attach(new OnlineNode("node", "host", { send: (text) => nodeFrames.push(JSON.parse(text)), close: () => undefined }));
  const client = Promise.withResolvers<Uint8Array>();
  const watchers = run.app.gateway.watchers;
  watchers.attach({ id: "phone", push: client.resolve });
  await watchers.watch("phone", [{ topic: "domain" }]);
  changeNetwork([vpn, "home.example.ts.net"]);
  const addrs = [vpn + ":8111", "home.example.ts.net:8111"];
  const frame = new FrameDecoder().push(await client.promise).frames[0];
  if (!frame) throw new Error("missing domain notification");
  expect(parsePacket(frame.payload)).toMatchObject({ ok: true, value: { message: { params: { topic: "domain", value: { addrs, fingerprint } } } } });
  expect(run.hub.addrs).toEqual(addrs);
  expect(nodeFrames).toEqual([{ type: "addrs_changed", addrs, fingerprint }]);
});

async function adminCli(dataDir: string, ...args: string[]) {
  const home = { dataDir, nodeDir: join(dataDir, "node"), inherited: {} };
  let output = "";
  const code = await runHubAdminCommand(args, home, {
    version: "1.0.0",
    isTTY: true,
    out: (line) => {
      output += line;
    },
  });
  return { code, output };
}

test("pair waits for a Docker host when every address is loopback, but direct installs can pair locally", async () => {
  await using cleanup = new AsyncDisposableStack();
  const addrs = ["127.0.0.1:8111", "127.0.0.2:8111", "localhost:8111", "[::1]:8111"];
  const { run } = await addressHub(cleanup, "docker", addrs);
  const dir = run.paths.root;
  expect(JSON.parse((await adminCli(dir, "pair", "--json")).output).error).toBe("setup_not_done");
  const initial = { domain_name: "Home", system_user: "owner", device: { name: "Container", platform: "linux" }, recovery: { method: "random" } };
  await callUnixRpc(run.paths.adminSocket, { op: "setup", params: { initial } });
  const setup = await adminCli(dir, "setup");
  const blocked = await adminCli(dir, "pair");
  expect(blocked.code).toBe(5);
  expect(blocked.output).not.toContain("\x1b[");
  expect(blocked.output).not.toContain("cove://");
  const json = await adminCli(dir, "pair", "--json");
  expect(json.code).toBe(blocked.code);
  const reply = JSON.parse(json.output);
  expect(reply).toMatchObject({ ok: false, error: "host_unreachable", data: { waiting_for_host_addresses: true } });
  expect(reply).not.toHaveProperty("link");
  expect(reply.hint).toContain("host node");
  expect(setup.output).toContain(reply.hint);
  expect(blocked.output).toContain(reply.hint);
  const direct = await addressHub(cleanup, "direct", addrs);
  expect((await adminCli(direct.run.paths.root, "pair")).output).toContain("Pairing link (one use)");
});

test("only the Docker setup credential reports host routes, including after restart", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { run, db, config, scheduler } = await addressHub(cleanup, "docker");
  expect(run.hub.addrs).toEqual(["127.0.0.1:8111"]);
  const initial = { domain_name: "Home", system_user: "owner", device: { name: "Container", platform: "linux", hardware_id: "shared" }, recovery: { method: "random" } };
  const setup = JSON.parse(await callUnixRpc(run.paths.adminSocket, { op: "setup", params: { initial } }));
  expect(setup.ok).toBe(true);
  expect((await adminCli(run.paths.root, "pair")).code).toBe(5);
  const { clock, newId, randomBytes } = run.app.gateway.deps;
  const join = { db, clock, newId, randomBytes, limiter: new AddressLimiter(), hub: { ...run.hub, addrs: [...run.hub.addrs] } };
  const facts = { node_version: "1.0.0", install: "direct", platform: "macos", os_version: "15", arch: "arm64" } as const;
  async function connected(token: string, hostname: string, hardwareId: string) {
    const joined = await enrollNode(join, { ...facts, hostname, hardware_id: hardwareId, token }, "127.0.0.1");
    if (!joined.ok) throw new Error(joined.error);
    const { credential } = joined.value;
    const authenticated = await authenticateNode(db, credential);
    if (authenticated.kind !== "node") throw new Error(authenticated.kind);
    const frames: HubToNode[] = [];
    const control = run.app.nodeControl(authenticated.node, { send: (text) => frames.push(HubToNodeSchema.parse(JSON.parse(text))), close: () => undefined });
    cleanup.defer(() => control.closed());
    await control.receive(JSON.stringify({ type: "hello", hostname, hardware_id: hardwareId, ...facts, protocol: { min: NODE_PROTOCOL_MIN, max: NODE_PROTOCOL_MAX } }));
    return { control, frames, credential };
  }
  const ordinary = await db.transaction((tx) => issueCode(tx, join, "node_join", JOIN_CODE_TTL_MS, clock.now()));
  const remote = await connected(ordinary.code, "Remote", "shared");
  expect(remote.frames[0]).toMatchObject({ type: "welcome" });
  expect(remote.frames[0]).not.toHaveProperty("report_host_addresses");
  expect(await authenticateNode(db, remote.credential.replace("cvn_", "cvhn_"))).toEqual({ kind: "invalid" });
  const report = (hosts: string[]) => JSON.stringify({ type: "host_addresses", hosts });
  await remote.control.receive(report([lan]));
  expect(run.hub.addrs).toEqual(["127.0.0.1:8111"]);
  const again = async () => JSON.parse(await callUnixRpc(run.paths.adminSocket, { op: "setup", params: {} })).value;
  expect(await again()).toHaveProperty("join_token");
  const host = await connected(setup.value.join_token, "Host", "actual-host");
  expect(host.frames[0]).toMatchObject({ type: "welcome", report_host_addresses: true });
  expect(await again()).not.toHaveProperty("join_token");
  await host.control.receive(report([lan, vpn, "home.example.ts.net"]));
  const addrs = [lan + ":8111", vpn + ":8111", "home.example.ts.net:8111"];
  expect(run.hub.addrs).toEqual(addrs);
  expect(remote.frames).toContainEqual({ type: "addrs_changed", addrs, fingerprint: run.hub.fingerprint });
  const paired = await adminCli(run.paths.root, "pair");
  expect(paired.code).toBe(0);
  expect(paired.output).toContain("\x1b[");
  expect(paired.output).toContain("Pairing link (one use)");
  await host.control.receive(report([vpn, lan, "home.example.ts.net"]));
  await remote.control.receive(report(["10.1.2.3"]));
  expect(remote.frames.filter((f) => f.type === "addrs_changed")).toHaveLength(1);
  expect(JSON.parse(await callUnixRpc(run.paths.adminSocket, { op: "status", params: {} })).value.addrs).toEqual(addrs);
  const machine = { scheduler, readNetworkHosts: () => ["172.16.0.1"] };
  const bound = { ...config, listen: { ...listen, port: 8111 }, addrs: ["manual.example:443", "auto"] };
  const restart = await prepareAddresses(bound, machine, run.hub, run.paths.hostAddresses);
  expect(restart.hub.addrs).toEqual(["manual.example:443", ...addrs]);
  const manual = await prepareAddresses({ ...bound, addrs: ["manual.example:443"] }, machine, run.hub, run.paths.hostAddresses);
  expect(manual.hub.addrs).toEqual(["manual.example:443"]);
  expect(manual.onHostAddresses).toBeUndefined();
});

test("a host report can only supply unicast addresses or host names, never an endpoint or port", () => {
  for (const hosts of [[], ["127.0.0.1"], ["0x7f.0.1"], ["::1"], ["2::1"], ["0.0.0.0"], ["169.254.1.2"], ["fe80::1"], ["host.example:31337"], ["a /b"], ["abc\n"]]) {
    expect(NodeToHubSchema.safeParse({ type: "host_addresses", hosts }).success).toBe(false);
  }
});
