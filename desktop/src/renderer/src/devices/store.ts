import { PAIRING_CODE_TTL_MS, parseConnectLink } from "@cove/backend/ops";
import { create, type StateCreator } from "zustand";
import { runDetached } from "../../../shared/detached";
import { deviceCommand, renameDeviceOnHub, renameDomainOnHub, revokeClientOnHub, runBackupOnHub } from "../data/device-web";
import { live } from "../data/live";
import { createPairingOp, type PairingRequest, samePairingRequest } from "../data/settings-ops";
import { leaveDomainOnHub } from "../data/settings-web";
import type { Round } from "../data/update-rounds";
import { firstTopic } from "../panes";
import { THIS_DEVICE, useSettings } from "../settings/store";
import { closeSession, currentDomain, installCommand, type SettingsData, topicOf } from "../shared";
import { recordAction, useStore } from "../store";
import { hubsOf } from "./model";
import { type SetupsState, setupActions, watchSetups } from "./setup-actions";
import { rounds } from "./simulate";

/*
 * The device module's own state (modules §4): what is renamed in place, the code a drawer shows while a
 * device is added, backups and update rounds under way, the agents being set up, and the stops. The drawer
 * itself (which card, which layer) is the window's (store.ts), as it follows the module and the domain.
 */

/** Adding a device to the current domain: as a node (command and join code) or as a client (QR and link). */
interface Pairing extends PairingRequest {
  /** Seconds left of the code's ten minutes. */
  remaining: number;
  /** When the hub says the code dies (ms since the epoch); the live path counts down to this, not by ticks. */
  expiresAt?: number;
  code: string;
  platform: "unix" | "windows";
  command?: string;
  windowsCommand?: string;
  failed?: boolean;
  /** The hub's pairing link (`cove://connect?v=1&…&code=…`), fetched from `client/create_pairing` in the App. */
  link?: string;
  /** A device that has joined as a node with this code. */
  joined?: string;
}

/** What cannot be undone, asked once: leave the domain (hub), remove the node, revoke the client. */
export type Stop = { kind: "leave" | "revoke" | "remove"; domain: string; id: string; clientId?: string };

/** How the simulated round and setups end (dev panel, `?outcome=`): all well, a node fails, the hub fails. */
export type Outcome = "ok" | "node" | "hub";

export interface DevicesState extends SetupsState {
  /** Which name is being renamed in place: `domain:<id>` or `device:<id>`. */
  renaming: string | null;
  pairing: Pairing | null;
  backingUp: Record<string, boolean>;
  /** Each domain's update round, until it has been seen through. */
  rounds: Record<string, Round>;
  outcome: Outcome;
  set(patch: Partial<DevicesState>): void;
  pair(kind: Pairing["kind"], domain: string, platform?: Pairing["platform"]): void;
  regenerate(): void;
  tick(): void;
  /** Only the issuing request can invalidate the displayed code. A new device alone is not evidence. */
  expire(request: PairingRequest): void;
  /** Dev panel: a new device joins as a node. */
  joinMachine(): void;
  rename(key: string, name: string): void;
  confirmStop(stop: Stop): void;
  backup(domain: string): void;
  checkUpdates(domain: string): void;
  updateAll(domain: string, retry?: boolean): void;
}

const PAIRING_SECONDS = PAIRING_CODE_TTL_MS / 1000;
let seq = 0;
/** A code that looks like the real ones (four and four, no look-alike letters). */
function code(index: number): string {
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let n = 7_919 * index + 104_729;
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += abc[n % abc.length];
    n = Math.floor(n / abc.length) + 31 * (i + index);
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Whatever takes a moment in the product (a backup) finishes after this in the prototype. */
const MOMENT = 900;

const OUTCOMES: readonly Outcome[] = ["ok", "node", "hub"];
const queried = new URLSearchParams(location.search).get("outcome");
const startOutcome: Outcome = OUTCOMES.find((o) => o === queried) ?? "ok";

type Machines = Record<string, { node: string; agents: { agent: string; version: string; logged_in: boolean | null; installed?: boolean }[] }>;
type Devices = Record<string, { name: string; platform: string; os: string; arch?: string; usage?: { cpu: number; memory: number[]; disk?: number[] } }>;
type Clients = Record<string, { device: string; paired_at: string; last_seen: string }[]>;

/** The settings sample with `patch` laid over it. */
export function patchData(patch: Partial<Record<keyof SettingsData, unknown>>): void {
  useSettings.setState((s) => ({ data: { ...s.data, ...patch } as SettingsData }));
}

function runLiveStop(stop: Stop): boolean {
  if (!live) return false;
  if (stop.kind === "revoke") {
    if (stop.clientId) runDetached("client.revoke", revokeClientOnHub(stop.domain, stop.id, stop.clientId));
    return true;
  }
  if (stop.kind === "leave") {
    runDetached("hub.leave", leaveDomainOnHub(stop.domain));
    return true;
  }
  runDetached("node.remove", deviceCommand(stop.domain, { device: stop.id }));
  return true;
}

/** Drops one domain from the preview snapshot: its rows leave the list, a session of it on screen closes; with none left, the first launch. */
function leavePreviewDomain(domain: string): void {
  const main = useStore.getState();
  const gone = new Set(main.snap.machines.filter((m) => m.domain === domain).map((m) => m.id));
  const snap = {
    ...main.snap,
    domains: main.snap.domains.filter((d) => d.id !== domain),
    machines: main.snap.machines.filter((m) => !gone.has(m.id)),
    worktrees: main.snap.worktrees.filter((w) => !gone.has(w.machine)),
    sessions: main.snap.sessions.filter((x) => !gone.has(x.machine)),
    archived: main.snap.archived.filter((x) => !gone.has(x.machine)),
    ...(main.snap.topics ? { topics: main.snap.topics.filter((topic) => topic.domain !== domain) } : {}),
  };
  const next = currentDomain(snap, main.domain === domain ? null : main.domain);
  const { detail } = main;
  const gonePage = detail.kind === "session" && ![...snap.sessions, ...snap.archived].some((x) => x.id === detail.id);
  const { topicPage: page } = main;
  const goneTopic = (page.kind === "topic" || page.kind === "replace") && !topicOf(snap, page.id);
  useStore.setState({
    snap,
    drawer: null,
    first: snap.domains.length === 0,
    domain: next,
    ...(gonePage || !next ? { detail: { kind: "empty" as const } } : {}),
    ...(goneTopic ? { topicPage: firstTopic(snap, null, null) } : {}),
  });
  if (main.scope === domain) main.setScope(null);
}

/** Adding a device: the code a drawer shows, its ten minutes, and (dev panel) a device joining with it. */
const pairing: StateCreator<DevicesState, [], [], Pick<DevicesState, "pair" | "regenerate" | "tick" | "expire" | "joinMachine">> = (set, get) => ({
  pair: (kind, domain, platform = "unix") => {
    if (live) {
      const pending: Pairing = { kind, domain, platform, requestId: crypto.randomUUID(), remaining: 0, code: "" };
      set({ pairing: pending });
      const finish = (patch: Partial<Pairing>) => set((s) => (samePairingRequest(s.pairing, pending) ? { pairing: { ...pending, ...patch } } : s));
      runDetached(
        "device.pair",
        createPairingOp(live, pending).then(finish, () => finish({ failed: true })),
      );
      return;
    }
    const index = ++seq;
    const hub = hubsOf(useSettings.getState().data)[domain];
    const commands = kind === "node" && hub ? { command: installCommand(hub), windowsCommand: installCommand(hub, true) } : {};
    set({ pairing: { kind, domain, platform, requestId: String(index), remaining: PAIRING_SECONDS, code: code(index), ...commands } });
    recordAction({ action: kind === "node" ? "node/create_join" : "client/create_pairing", domain });
  },
  regenerate: () => {
    const p = get().pairing;
    if (p) get().pair(p.kind, p.domain, p.platform);
  },
  // The live path recomputes from the hub's expiry, so a throttled window or two clocks apart cannot drift it.
  tick: () => {
    const p = get().pairing;
    if (!p || p.joined || p.remaining <= 0) return;
    const remaining = p.expiresAt === undefined ? p.remaining - 1 : Math.ceil((p.expiresAt - Date.now()) / 1000);
    if (remaining <= 0) get().expire(p);
    else if (remaining !== p.remaining) set({ pairing: { ...p, remaining } });
  },
  expire: (request) =>
    set((s) => {
      const p = s.pairing;
      if (!p || p.remaining <= 0 || !samePairingRequest(p, request)) return s;
      return { pairing: { ...p, remaining: 0 } };
    }),
  joinMachine: () => {
    const s = get();
    const snap = useStore.getState().snap;
    const domain = s.pairing?.domain ?? useStore.getState().domain ?? snap.domains[0]?.id ?? "";
    let n = 3;
    while (snap.machines.some((m) => m.id === `build-0${n}`)) n += 1;
    const id = `build-0${n}`;
    useStore.setState({ snap: { ...snap, machines: [...snap.machines, { id, domain, name: id }] } });
    const data = useSettings.getState().data;
    patchData({
      machines: { ...(data.machines as Machines), [id]: { node: data.latest_node, agents: [{ agent: "claude", version: "2.4.1", logged_in: true }] } },
      devices: { ...(data.devices as Devices), [id]: { name: id, platform: "linux", os: "Ubuntu 24.04", arch: "x86_64", usage: { cpu: 3, memory: [1.2, 16], disk: [12, 256] } } },
    });
    if (s.pairing?.kind === "node") set({ pairing: { ...s.pairing, joined: id } });
  },
});

export const useDevices = create<DevicesState>()((set, get, api) => ({
  renaming: null,
  pairing: null,
  backingUp: {},
  rounds: {},
  outcome: startOutcome,
  set: (patch) => set(patch),
  ...pairing(set, get, api),
  rename: (key, name) => {
    const colon = key.indexOf(":");
    const kind = key.slice(0, colon);
    const id = key.slice(colon + 1);
    const next = name.trim();
    set({ renaming: null });
    const snap = useStore.getState().snap;
    const before = kind === "domain" ? snap.domains.find((d) => d.id === id)?.name : (useSettings.getState().data.devices as Devices)[id]?.name;
    if (!next || next === before) return;
    recordAction({ action: kind === "domain" ? "domain/rename" : "device/rename", ...(kind === "domain" ? { domain: id } : { machine: id }), name: next });
    if (live) {
      if (kind === "domain") runDetached("domain.rename", renameDomainOnHub(id, next));
      else runDetached("device.rename", renameDeviceOnHub(id, next));
      return;
    }
    if (kind === "domain") {
      useStore.setState({ snap: { ...snap, domains: snap.domains.map((d) => (d.id === id ? { ...d, name: next } : d)) } });
      return;
    }
    // A device's name: the node's (sessions show it) and the device's own, so the two never disagree.
    useStore.setState({ snap: { ...snap, machines: snap.machines.map((m) => (m.id === id ? { ...m, name: next } : m)) } });
    const devices = useSettings.getState().data.devices as Devices;
    const dev = devices[id];
    if (dev) patchData({ devices: { ...devices, [id]: { ...dev, name: next } } });
  },
  confirmStop: (stop) => {
    recordAction({
      action: stop.kind === "leave" ? "hub/leave" : stop.kind === "remove" ? "node/remove" : "client/revoke",
      domain: stop.domain,
      ...(stop.kind === "leave" ? {} : { machine: stop.id }),
    });
    if (runLiveStop(stop)) return;
    const main = useStore.getState();
    const data = useSettings.getState().data;
    if (stop.kind === "revoke") {
      const clients = data.clients as Clients;
      patchData({ clients: { ...clients, [stop.domain]: (clients[stop.domain] ?? []).filter((c) => c.device !== stop.id) } });
      useStore.setState({ drawer: null });
      return;
    }
    if (stop.kind === "remove") {
      let snap = main.snap;
      for (const x of snap.sessions.filter((y) => y.machine === stop.id)) snap = closeSession(snap, x.id);
      useStore.setState({ snap: { ...snap, machines: snap.machines.filter((m) => m.id !== stop.id) }, drawer: null });
      return;
    }
    leavePreviewDomain(stop.domain);
  },
  backup: (domain) => {
    set((s) => ({ backingUp: { ...s.backingUp, [domain]: true } }));
    recordAction({ action: "backup/run", domain });
    const done = () => set((s) => ({ backingUp: { ...s.backingUp, [domain]: false } }));
    if (live) {
      runDetached("backup.run", runBackupOnHub(domain).finally(done));
      return;
    }
    setTimeout(() => {
      const domains = useSettings.getState().data.domains as Record<string, { backup: Record<string, unknown> }>;
      const d = domains[domain];
      done();
      if (d) patchData({ domains: { ...domains, [domain]: { ...d, backup: { ...d.backup, last: { at: useStore.getState().snap.now, result: "ok", size: "18.5 MB" } } } } });
    }, MOMENT);
  },
  ...rounds(set, get, api),
  ...setupActions(set, get, api),
}));

watchSetups(useDevices);

// A drawer that adds a device mints its code as it opens, and drops it as it closes; leaving a drawer drops
// a rename half done. The setups and rounds go on (the hub runs them), whatever the drawer shows.
useStore.subscribe((s, prev) => {
  if (s.dataset !== prev.dataset) useDevices.setState({ rounds: {}, setups: {}, loginHints: {}, closedSetups: {}, sampleLines: {}, backingUp: {} });
  if (s.drawer === prev.drawer && s.domain === prev.domain) return;
  const kind = s.drawer?.kind === "addNode" ? "node" : s.drawer?.kind === "pairClient" ? "client" : null;
  const devices = useDevices.getState();
  if (kind && s.domain && (devices.pairing?.kind !== kind || devices.pairing.domain !== s.domain)) devices.pair(kind, s.domain);
  else if (!kind && devices.pairing) useDevices.setState({ pairing: null });
  if (devices.renaming) useDevices.setState({ renaming: null });
});

/** The device module with the Join Domain drawer open, carrying a `cove://connect?…` link when the OS handed one in. */
export function openJoinDomain(link?: string): void {
  if (typeof link === "string" && link !== "") useSettings.setState({ pendingLink: link });
  useStore.getState().openDrawer({ kind: "joinDomain" });
}

/**
 * The sample's Join Domain: a link that reads is a domain joined, named after its hub's host, its hub on a device
 * this one has not met, this device its one client; the window goes over to it (modules §1“Domain”).
 */
export function joinSampleDomain(link: string): void {
  const parsed = parseConnectLink(link);
  if (!parsed.ok) return;
  const address = parsed.target.addrs[0] ?? parsed.target.hub_id;
  const host = address.split(":")[0] ?? address;
  const id = host.split(".")[0] ?? host;
  const snap = useStore.getState().snap;
  if (!snap.domains.some((d) => d.id === id)) {
    const data = useSettings.getState().data;
    const domains = data.domains as Record<string, Record<string, unknown>>;
    const hubDevice = `${id}-hub`;
    patchData({
      domains: {
        ...domains,
        [id]: {
          ...structuredClone(Object.values(domains)[0]),
          address,
          fingerprint: "7c21d0e48a5f3b9216e4c07d1a3f85b2e96c40d7f1a2b3c4d5e6f708192a3b4c",
          hub: { device: hubDevice, runtime: "docker" },
          hub_version: data.latest_node,
        },
      },
      devices: { ...(data.devices as Devices), [hubDevice]: { name: id, platform: "linux", os: "Ubuntu 24.04", arch: "x86_64", usage: { cpu: 5, memory: [2.1, 8], disk: [40, 256] } } },
      clients: { ...(data.clients as Clients), [id]: [{ device: THIS_DEVICE, paired_at: snap.now, last_seen: snap.now }] },
    });
    useStore.setState({ snap: { ...snap, domains: [...snap.domains, { id, name: id }] } });
  }
  useStore.getState().setDomain(id);
}
