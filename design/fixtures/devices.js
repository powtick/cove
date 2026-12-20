// @ts-check
/**
 * Devices and their roles in a domain (design/modules.md §4). The desktop renderer uses these rules for the device module.
 *
 * A device is one physical thing: a Mac, a Linux server, an iPhone, an iPad. A role is a connection it
 * holds in a domain:
 * - hub: the domain's centre; exactly one device per domain (settings `domains.<id>.hub.device`).
 * - node: runs agents and is wired to the hub; a device is a node in one domain at most (the snapshot's `machines`).
 * - client: the Cove app paired with the hub; a device can be a client of several (settings `clients`).
 *
 * The graph draws connections, not devices: one card per role, so a device holding two roles shows twice
 * (`connectionsOf`). Each card points at the one device record; the device page is per device (`deviceIn`).
 *
 * Also the words and numbers the device module shows (the countdown, the install command, how long a
 * device has been offline or up, a node's agents in a word).
 *
 * Pure: no clock, no DOM. A device's name is the snapshot's machine name when it is a node (renaming
 * it there renames it everywhere), else the settings sample's.
 */

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {"hub" | "node" | "client"} Role */
/** @typedef {import("../tokens/marks.js").Platform} Platform */
/**
 * @typedef {{ cpu: number, memory: [number, number], disk?: [number, number], cores?: number[], load?: [number, number, number], uptime_s?: number, disk_free?: number }} Usage
 */
/**
 * A physical device. `model` is what the platform logo cannot say (MacBook Pro, iPhone); a Linux server has none.
 * Usage: CPU in % (the average; `cores` each core's), memory and disk as [used, total] GB, the load
 * average over 1, 5 and 15 minutes, how long it has been up, and the disk's free GB when the hub says.
 * @typedef {{ name: string, platform: Platform, model?: string, os: string, arch?: string, usage?: Usage }} DeviceInfo
 */
/** @typedef {{ device: string, paired_at: string, last_seen: string }} Client */
/** @typedef {{ device: string, runtime: "docker" | "direct" }} HubHost */
/**
 * What this reads from the settings sample (design/fixtures/settings.json, one dataset).
 * @typedef {{ domains: Record<string, { hub: HubHost }>, devices: Record<string, DeviceInfo>, clients: Record<string, Client[]> }} DeviceData
 */

/**
 * One device in one domain: what it is, and the roles it holds there.
 * @typedef {object} DomainDevice
 * @property {string} id
 * @property {string} name
 * @property {Platform} platform
 * @property {Role[]} roles          in the order hub, node, client
 * @property {DeviceInfo} info
 * @property {Client | null} client  its pairing with this domain, when it is a client here
 * @property {"online" | "offline" | "unreachable" | "seen"} status
 *   node or hub: online / offline (its node is not connected) / unreachable (the hub is out of reach: shown from the cache);
 *   client only: seen (when it was last online is all there is)
 */

const ROLE_ORDER = /** @type {const} */ (["hub", "node", "client"]);

/**
 * One card on a domain's graph: one role one device holds there.
 * @typedef {object} RoleCard
 * @property {Role} role
 * @property {DomainDevice} device   the device it runs on (name, platform, model, usage)
 * @property {"online" | "offline" | "unreachable" | "seen"} status
 *   hub: online, or unreachable; node: its own state; client: seen (when it was last online is all there is)
 * @property {boolean} usage         whether this card carries the device's CPU, memory and disk (see `usageRole`)
 */

/**
 * One domain as its connections: the hub in the middle, one card per node (snapshot order, left on the
 * desktop) and one per client (pairing order, right), each wired to the hub. A device with two roles
 * here has two cards; its numbers go on one of them only.
 * @param {Snapshot} snap @param {DeviceData} data @param {string} domain
 * @returns {{ hub: RoleCard | null, nodes: RoleCard[], clients: RoleCard[] }}
 */
export function connectionsOf(snap, data, domain) {
  if (!snap.domains.some((x) => x.id === domain)) return { hub: null, nodes: [], clients: [] };
  /** @param {Role} role @param {string} id @returns {RoleCard[]} */
  const card = (role, id) => {
    const device = deviceIn(snap, data, domain, id);
    if (!device) return [];
    const status = role === "client" ? "seen" : role === "hub" ? (device.status === "unreachable" ? "unreachable" : "online") : device.status;
    return [{ role, device, status, usage: hasUsage(device) && usageRole(device) === role }];
  };
  const hubId = data.domains[domain]?.hub?.device;
  return {
    hub: (hubId ? card("hub", hubId) : [])[0] ?? null,
    nodes: snap.machines.filter((m) => m.domain === domain).flatMap((m) => card("node", m.id)),
    clients: (data.clients[domain] ?? []).flatMap((c) => card("client", c.device)),
  };
}

/**
 * Which of a device's cards carries its CPU, memory and disk, so they show once: its node card, else its
 * hub card (the hub's card shows none, its drawer's status card does); a device that is only a client has none.
 * @param {DomainDevice} dev @returns {Role | null}
 */
export function usageRole(dev) {
  return dev.roles.includes("node") ? "node" : dev.roles.includes("hub") ? "hub" : null;
}

/**
 * One device in one domain, or null when it holds no role there.
 * @param {Snapshot} snap @param {DeviceData} data @param {string} domain @param {string} id
 * @returns {DomainDevice | null}
 */
export function deviceIn(snap, data, domain, id) {
  const d = snap.domains.find((x) => x.id === domain);
  if (!d) return null;
  const machine = snap.machines.find((m) => m.id === id && m.domain === domain);
  const client = (data.clients[domain] ?? []).find((c) => c.device === id) ?? null;
  /** @type {Role[]} */
  const held = [];
  if (data.domains[domain]?.hub?.device === id) held.push("hub");
  if (machine) held.push("node");
  if (client) held.push("client");
  if (held.length === 0) return null;
  const info = data.devices[id] ?? { name: id, platform: /** @type {Platform} */ ("linux"), os: "" };
  const roles = ROLE_ORDER.filter((r) => held.includes(r));
  /** @type {DomainDevice["status"]} */
  let status = "seen";
  if (d.hub === "unreachable" && (machine || roles.includes("hub"))) status = "unreachable";
  else if (machine) status = machine.status === "offline" ? "offline" : "online";
  else if (roles.includes("hub")) status = "online";
  return { id, name: machine?.name ?? info.name, platform: info.platform, roles, info, client, status };
}

/**
 * Whether the device's own numbers (CPU, memory, disk) can be shown: Cove runs a process on it (a node
 * or the hub) and it reports them. An offline device has none; with the hub out of reach they are the
 * last ones it sent.
 * @param {DomainDevice} dev
 */
export function hasUsage(dev) {
  return dev.status !== "offline" && dev.status !== "seen" && dev.info.usage !== undefined;
}

/** @typedef {{ warn: number, critical: number }} Thresholds */
/** @typedef {"ok" | "warn" | "critical"} Level */

/**
 * A resource's tier (foundations §Colors “Three-tier resource usage colors”; the names are design/usecases/resources.json's): below
 * `warn` ok (`resLow`), from `warn` warn (`resMid`), from `critical` critical (`err`). The thresholds are the
 * hub's (`_cove/hello`), else design/usecases/resources.json.
 * @param {number} percent @param {Thresholds} t @returns {Level}
 */
export function levelOf(percent, t) {
  if (percent >= t.critical) return "critical";
  return percent >= t.warn ? "warn" : "ok";
}

/** A percent rounded to a whole one and kept within 0–100. @param {number} n */
const whole = (n) => Math.min(100, Math.max(0, Math.round(n)));

/** @param {number} used @param {number} total */
const share = (used, total) => (total > 0 ? whole((used / total) * 100) : 0);

/**
 * A device's use in rounded percents: CPU (the average, and each core's), memory, and the disk when known.
 * @param {Usage} u
 * @returns {{ cpu: number, cores: number[], memory: number, disk: number | null }}
 */
export function percents(u) {
  return { cpu: whole(u.cpu), cores: (u.cores ?? []).map(whole), memory: share(u.memory[0], u.memory[1]), disk: u.disk ? share(u.disk[0], u.disk[1]) : null };
}

/**
 * Whether a domain's devices light its red dot (modules §4 “States”): the hub's last backup failed, or an
 * online device's memory or disk is at the critical tier. CPU does not count, nor an offline device; a
 * hub out of reach shows nothing red at all. An update round with failures is the caller's to add.
 * @param {Snapshot} snap @param {DeviceData & { domains: Record<string, { backup?: { last?: { result?: string } } }> }} data
 * @param {string} domain @param {Thresholds} t
 */
export function devicesInError(snap, data, domain, t) {
  const d = snap.domains.find((x) => x.id === domain);
  if (!d || d.hub) return false;
  const last = data.domains[domain]?.backup?.last;
  if (last && last.result !== "ok") return true;
  const { hub, nodes } = connectionsOf(snap, data, domain);
  return [hub, ...nodes].some((c) => {
    if (!c || !hasUsage(c.device) || !c.device.info.usage) return false;
    const p = percents(c.device.info.usage);
    return p.memory >= t.critical || (p.disk !== null && p.disk >= t.critical);
  });
}

// ---------------------------------------------------------------- what the device module shows

/** @typedef {import("../strings/format.js").Translate} Translate */

/** The hub id the sample links name; the fixture hubs have none of their own. */
export const SAMPLE_HUB_ID = "0190a8f0-0000-7000-8000-000000000005";

/** mm:ss for a countdown. @param {number} seconds */
export function clock(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The fingerprint as people compare it: first 8 hex digits + ellipsis + last 4 (foundations §Truncation). @param {string} hex */
export function shortFingerprint(hex) {
  return hex.length < 12 ? hex : `${hex.slice(0, 4)} ${hex.slice(4, 8)} … ${hex.slice(-4)}`;
}

/** The commands shown and copied on both pairing screens. */
export const HUB_COMMAND = { setup: "cove hub setup", upgrade: "cove hub upgrade" };

/**
 * The command a new node runs: it trusts only this hub's key; the join code is not in it (the script asks for it).
 * @param {{ address: string, pin: string }} hub
 */
export function installCommand(hub, windows = false) {
  if (windows) return `curl.exe -q -fsS -k --pinnedpubkey 'sha256//${hub.pin}' 'https://${hub.address}/install.ps1' | Out-String | iex`;
  return `curl -fsS -k --pinnedpubkey 'sha256//${hub.pin}' https://${hub.address}/install.sh | sh`;
}

/** An attachment limit given in MB: 「500 MB」, or 「1 GB」 from 1024 up. @param {number} mb @param {Translate} t */
export function sizeLimit(mb, t) {
  return mb < 1024 ? t("devices.mb", { n: mb }) : t("devices.gb", { n: mb / 1024 });
}

/** A length of time in the largest unit that fits: minutes (at least one), hours, else days. @param {number} secs @param {Translate} t */
function duration(secs, t) {
  if (secs < 3600) return t("devices.minutes", { n: Math.max(1, Math.floor(secs / 60)) });
  if (secs < 86_400) {
    const h = Math.floor(secs / 3600);
    return h === 1 ? t("devices.hours1") : t("devices.hours", { n: h });
  }
  const d = Math.floor(secs / 86_400);
  return d === 1 ? t("devices.days1") : t("devices.days", { n: d });
}

/**
 * How long a device has been offline (「离线 1 天」), or just 「离线」 when unknown.
 * @param {string | undefined} lastSeen @param {string} now the snapshot's @param {Translate} t
 */
export function offlineText(lastSeen, now, t) {
  if (!lastSeen) return t("devices.offline");
  return t("devices.offlineFor", { dur: duration(Math.max(0, Math.floor((Date.parse(now) - Date.parse(lastSeen)) / 1000)), t) });
}

/** How long a device has been up (「已运行 4 天 18 小时」). @param {number} secs @param {Translate} t */
export function uptimeText(secs, t) {
  const days = Math.floor(secs / 86_400);
  const hours = Math.floor((secs % 86_400) / 3600);
  return t("devices.uptime", { dur: days > 0 ? t("devices.dayHours", { d: days, h: hours }) : duration(secs, t) });
}

/**
 * A node's agents in a word (the 「agent」 row's value): how many are signed out and how many not installed
 * (both, joined), else how many there are. One whose sign-in the node cannot tell counts as neither.
 * @param {readonly { installed?: boolean, logged_in: boolean | null }[]} agents @param {Translate} t
 */
export function agentsSummary(agents, t) {
  const signedOut = agents.filter((a) => a.installed !== false && a.logged_in === false).length;
  const missing = agents.filter((a) => a.installed === false).length;
  const parts = [...(signedOut > 0 ? [t("devices.signedOutN", { n: signedOut })] : []), ...(missing > 0 ? [t("devices.notInstalledN", { n: missing })] : [])];
  return parts.length > 0 ? parts.join(" · ") : t("devices.agentsN", { n: agents.length });
}
