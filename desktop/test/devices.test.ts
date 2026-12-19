import { describe, expect, test } from "bun:test";
import { type Snapshot, withConnection } from "../../design/fixtures/attention.js";
import {
  agentsSummary,
  clock,
  connectionsOf,
  type DeviceData,
  deviceIn,
  devicesInError,
  hasUsage,
  installCommand,
  type Level,
  levelOf,
  offlineText,
  percents,
  type RoleCard,
  shortFingerprint,
  sizeLimit,
  uptimeText,
  usageRole,
} from "../../design/fixtures/devices.js";
import sampleJson from "../../design/fixtures/sample.json";
import settingsJson from "../../design/fixtures/settings.json";
import { makeT } from "../../design/strings/format.js";
import zh from "../../design/strings/zh.json";
import { PLATFORM_LOGOS } from "../../design/tokens/marks.js";
import resources from "../../design/usecases/resources.json";

/** The samples are JSON: loosely typed (a plain array where the rules read a pair), read as the rules type them. */
function deviceData(json: unknown): DeviceData {
  return json as DeviceData;
}

const sample = sampleJson as Snapshot;
const data = deviceData(settingsJson.demo);
const ids = (list: RoleCard[]) => list.map((x) => x.device.id);

describe("devices", () => {
  test("each domain as its connections: the hub in the middle, one card per node and per client, a device once per role", () => {
    const studio = connectionsOf(sample, data, "studio");
    expect(studio.hub?.role).toBe("hub");
    expect(studio.hub?.device.id).toBe("mini");
    expect(ids(studio.nodes)).toEqual(["mini", "mbp"]);
    expect(ids(studio.clients)).toEqual(["mbp", "iphone", "ipad"]);
    expect(studio.nodes.every((c) => c.role === "node") && studio.clients.every((c) => c.role === "client")).toBe(true);
    // Both of the MacBook Pro's cards point at the one device.
    expect(studio.nodes[1]?.device).toEqual(studio.clients[0]?.device);
    const lab = connectionsOf(sample, data, "lab");
    expect(lab.hub?.device.id).toBe("studio");
    expect(ids(lab.nodes)).toEqual(["studio", "build-01", "build-02", "win-pc"]);
    expect(ids(lab.clients)).toEqual(["mbp", "iphone"]);
    expect(connectionsOf(sample, data, "nowhere")).toEqual({ hub: null, nodes: [], clients: [] });
  });

  test("a card's status is its role's: the hub online or out of reach, a node its own, a client only seen", () => {
    const lab = connectionsOf(sample, data, "lab");
    expect(lab.nodes.map((c) => c.status)).toEqual(["online", "online", "offline", "online"]);
    expect(lab.clients.map((c) => c.status)).toEqual(["seen", "seen"]);
    const out = connectionsOf(withConnection(sample, "hub", "mini"), data, "studio");
    expect(out.hub?.status).toBe("unreachable");
    expect(out.nodes.map((c) => c.status)).toEqual(["unreachable", "unreachable"]);
    expect(out.clients.map((c) => c.status)).toEqual(["seen", "seen", "seen"]);
  });

  test("a device's numbers show once: on its node card, else its hub card; never on a client card", () => {
    const cards = (domain: string) => {
      const g = connectionsOf(sample, data, domain);
      return [g.hub, ...g.nodes, ...g.clients].filter((c): c is RoleCard => c !== null);
    };
    const carrying = (domain: string) =>
      cards(domain)
        .filter((c) => c.usage)
        .map((c) => `${c.role}:${c.device.id}`);
    expect(carrying("studio")).toEqual(["node:mini", "node:mbp"]);
    expect(carrying("lab")).toEqual(["node:studio", "node:build-01", "node:win-pc"]);
    const hubOnly = {
      ...data,
      domains: { ...data.domains, studio: { hub: { device: "iphone", runtime: "docker" as const } } },
      devices: { ...data.devices, iphone: { ...data.devices.iphone!, usage: { cpu: 5, memory: [3, 8] as [number, number] } } },
    };
    const moved = connectionsOf(sample, hubOnly, "studio");
    expect(moved.hub?.usage).toBe(true);
    expect(usageRole(moved.hub!.device)).toBe("hub");
    expect(moved.clients.find((c) => c.device.id === "iphone")?.usage).toBe(false);
  });

  test("status: a node online or offline, everything with a node or the hub unknown when the hub is out of reach, a client only seen", () => {
    expect(deviceIn(sample, data, "lab", "build-02")?.status).toBe("offline");
    expect(deviceIn(sample, data, "lab", "build-01")?.status).toBe("online");
    expect(deviceIn(sample, data, "lab", "iphone")?.status).toBe("seen");
    const out = withConnection(sample, "hub", "mini");
    expect(deviceIn(out, data, "studio", "mini")?.status).toBe("unreachable");
    expect(deviceIn(out, data, "studio", "mbp")?.status).toBe("unreachable");
    expect(deviceIn(out, data, "studio", "ipad")?.status).toBe("seen");
    expect(deviceIn(out, data, "lab", "studio")?.status).toBe("online");
    expect(deviceIn(sample, data, "lab", "mini")).toBeNull();
  });

  test("usage only for a device Cove runs on and can read", () => {
    expect(hasUsage(deviceIn(sample, data, "studio", "mini")!)).toBe(true);
    expect(hasUsage(deviceIn(sample, data, "lab", "build-02")!)).toBe(false);
    expect(hasUsage(deviceIn(sample, data, "studio", "iphone")!)).toBe(false);
  });

  test("resources as whole percents in three tiers; the module is in error on a failed backup or a full disk or memory", () => {
    const thresholds = { warn: 70, critical: 90 };
    expect([levelOf(69, thresholds), levelOf(70, thresholds), levelOf(90, thresholds)]).toEqual(["ok", "warn", "critical"]);
    const studio = deviceIn(sample, data, "lab", "studio")!;
    expect(percents(studio.info.usage!)).toMatchObject({ cpu: 41, memory: 60, disk: 100 });
    expect(devicesInError(sample, data, "studio", thresholds)).toBe(false);
    expect(devicesInError(sample, data, "lab", thresholds)).toBe(true);
    // Not the backup alone: the lab hub's disk is full too.
    const backedUp = structuredClone(settingsJson.demo);
    backedUp.domains.lab.backup.last.result = "ok";
    expect(devicesInError(sample, deviceData(backedUp), "lab", thresholds)).toBe(true);
    expect(devicesInError(withConnection(sample, "hub", "studio"), data, "lab", thresholds)).toBe(false);
  });

  test("platform logos: Apple for macOS, iOS and iPadOS; Linux and Windows their own", () => {
    expect([PLATFORM_LOGOS.of.macos, PLATFORM_LOGOS.of.ios, PLATFORM_LOGOS.of.ipados, PLATFORM_LOGOS.of.linux, PLATFORM_LOGOS.of.windows]).toEqual(["apple", "apple", "apple", "linux", "windows"]);
    const logos = Object.values(PLATFORM_LOGOS.logos);
    expect(new Set(logos).size).toBe(3);
    for (const d of logos) expect(d.startsWith("M")).toBe(true);
  });
});

describe("what both device modules write", () => {
  const t = makeT(zh);

  test("the countdown, the fingerprint, the install command and the attachment limit", () => {
    expect([clock(600), clock(59), clock(0)]).toEqual(["10:00", "0:59", "0:00"]);
    expect(shortFingerprint("3f9a1c0e5d27b844")).toBe("3f9a 1c0e … b844");
    expect(shortFingerprint("3f9a1c0e")).toBe("3f9a1c0e");
    const command = installCommand({ address: "studio.tail-a1b2.ts.net:7443", pin: "Pz6a=" });
    expect(command).toBe("curl -fsS -k --pinnedpubkey 'sha256//Pz6a=' https://studio.tail-a1b2.ts.net:7443/install.sh | sh");
    expect(installCommand({ address: "studio.tail-a1b2.ts.net:7443", pin: "Pz6a=" }, true)).toBe(
      "curl.exe -q -fsS -k --pinnedpubkey 'sha256//Pz6a=' 'https://studio.tail-a1b2.ts.net:7443/install.ps1' | Out-String | iex",
    );
    expect([sizeLimit(500, t), sizeLimit(1024, t)]).toEqual(["500 MB", "1 GB"]);
  });

  test("offline and up times in their largest unit", () => {
    const now = "2026-12-07T12:00:00Z";
    expect(offlineText(undefined, now, t)).toBe("离线");
    expect(offlineText("2026-12-07T11:59:30Z", now, t)).toBe("离线 1 分钟");
    expect(offlineText("2026-12-07T11:00:00Z", now, t)).toBe("离线 1 小时");
    expect(offlineText("2026-12-06T12:00:00Z", now, t)).toBe("离线 1 天");
    expect(offlineText("2026-12-04T09:00:00Z", now, t)).toBe("离线 3 天");
    expect(uptimeText(4 * 86_400 + 18 * 3600, t)).toBe("已运行 4 天 18 小时");
    expect(uptimeText(5 * 3600, t)).toBe("已运行 5 小时");
  });

  test("a node's agents in a word: signed out and missing, else how many; an unknown sign-in is neither", () => {
    const ready = { installed: true, logged_in: true };
    expect(agentsSummary([ready, { installed: true, logged_in: false }, { installed: false, logged_in: null }], t)).toBe("1 个未登录 · 1 个未安装");
    expect(agentsSummary([ready, { installed: true, logged_in: null }], t)).toBe("2 个");
  });
});

describe("resource tiers and the red dot (design/usecases/resources.json)", () => {
  const thresholds = { warn: resources.thresholds.warn_percent, critical: resources.thresholds.critical_percent };

  for (const c of resources.meter_cases) {
    test(`meter ${c.id}`, () => {
      expect(levelOf(c.input.percent, thresholds)).toBe(c.expected.level as Level);
    });
  }

  for (const c of resources.sample_cases) {
    test(`sample ${c.id}`, () => {
      const cores = c.input.cpu.per_core;
      const p = percents({
        cpu: cores.length > 0 ? cores.reduce((a, b) => a + b, 0) / cores.length : 0,
        cores,
        memory: [c.input.memory.used_bytes, c.input.memory.total_bytes],
        disk: [c.input.disk.used_bytes, c.input.disk.total_bytes],
      });
      const level = (n: number) => levelOf(n, thresholds);
      // The usecase JSON reads its levels as plain strings.
      const got: Record<string, number | string | null> = {
        cpu_percent: p.cpu,
        cpu_level: level(p.cpu),
        memory_percent: p.memory,
        memory_level: level(p.memory),
        disk_percent: p.disk,
        disk_level: level(p.disk ?? 0),
      };
      expect(got).toEqual(c.expected);
    });
  }

  // One domain with the case's devices, each a node; the first one also runs the hub. As useDevicesInError:
  // a domain with a hub state is skipped, and an update round with failures is the caller's to add.
  for (const c of resources.domain_dot_cases) {
    test(`domain dot ${c.id}`, () => {
      const ids = c.input.devices.map((_, i) => `dev-${i}`);
      const hub = !c.input.hub_reachable ? ("unreachable" as const) : c.input.domain_unavailable ? ("hub_outdated" as const) : undefined;
      const snap: Snapshot = {
        ...sample,
        domains: [{ id: "d", name: "d", ...(hub ? { hub } : {}) }],
        machines: c.input.devices.map((d, i) => ({ id: ids[i] ?? "", domain: "d", name: ids[i] ?? "", ...(d.online ? {} : { status: "offline" as const }) })),
      };
      const devices = Object.fromEntries(
        c.input.devices.map((d, i) => [ids[i], { name: ids[i], platform: "linux", os: "", usage: { cpu: d.cpu_percent, memory: [d.memory_percent, 100], disk: [d.disk_percent, 100] } }]),
      );
      const caseData = deviceData({
        domains: { d: { hub: { device: "dev-0", runtime: "direct" }, backup: { last: { result: c.input.backup_failed ? "failed" : "ok" } } } },
        devices,
        clients: {},
      });
      const inError = devicesInError(snap, caseData as Parameters<typeof devicesInError>[1], "d", thresholds);
      // A domain out of reach or unusable is never in error, whatever its devices last said.
      if (hub) expect(inError).toBe(false);
      expect(!hub && (inError || c.input.update_failed)).toBe(c.expected.error_dot);
    });
  }
});
