// The `Device` clients see (docs/architecture/api.md §1.6): the stored rows, what the hub holds in memory about
// the node (online, update step, outbox error, latest resources), and the caller's own device. Pure; the `devices`
// topic and `device/list|get` both build it here.
import { agentsInPickerOrder, type Client, type Device } from "../../ops/index.js";
import type { AgentFileStatus, DeviceAgent, LoginKeychain, OutboxError, Resources, UpdateTargetState } from "../../shared/schemas/device.js";

export interface DeviceRecord {
  readonly id: string;
  readonly name: string;
  readonly platform: Device["platform"];
  readonly arch: string | null;
  readonly os_version: string | null;
  readonly model: string | null;
  readonly is_hub: boolean;
  readonly last_seen_at: string | null;
  readonly version: number;
}

/** The node role, when the device has one that is not removed. */
export interface NodeRecord {
  readonly host_id: string;
  readonly version: string;
}

/** What the hub knows about a node only while it runs. */
export interface NodeLive {
  readonly agents?: readonly DeviceAgent[] | undefined;
  readonly agent_files?: AgentFileStatus[] | undefined;
  readonly login_keychain?: LoginKeychain | undefined;
  readonly online: boolean;
  readonly last_seen_at?: string | undefined;
  readonly update?: UpdateTargetState | undefined;
  readonly update_error?: string | undefined;
  readonly outbox_error?: OutboxError | undefined;
  readonly resources?: Resources | undefined;
}

/** A client that is not revoked. */
export interface ClientRecord {
  readonly id: string;
  readonly kind: Client["kind"];
  readonly app_version: string;
  readonly paired_at: string;
  readonly last_seen_at: string | null;
  readonly online: boolean;
}

export interface DeviceFacts {
  readonly device: DeviceRecord;
  readonly node?: NodeRecord | undefined;
  readonly node_live?: NodeLive | undefined;
  readonly agents: readonly DeviceAgent[];
  readonly clients: readonly ClientRecord[];
  /** On the hub's device: the hub's version and how it is installed. */
  readonly hub?: { readonly version: string; readonly install: "docker" | "direct" } | undefined;
}

export interface Viewer {
  /** The caller's client, when it is one. */
  readonly client?: string | undefined;
}

export function deviceView(facts: DeviceFacts, viewer: Viewer): Device {
  const { device, node, hub } = facts;
  const live = facts.node_live ?? { online: false };
  const clients = facts.clients.map((c) => clientView(c, viewer));
  const nodeOnline = node !== undefined && live.online;
  const view: Device = {
    id: device.id,
    name: device.name,
    platform: device.platform,
    is_hub: device.is_hub,
    clients,
    online: device.is_hub || nodeOnline || clients.some((c) => c.online),
    local: viewer.client !== undefined && clients.some((c) => c.current),
    version: device.version,
  };
  if (device.arch !== null) view.arch = device.arch;
  if (device.os_version !== null) view.os_version = device.os_version;
  if (device.model !== null) view.model = device.model;
  if (device.is_hub && hub !== undefined) view.hub = { version: hub.version, install: hub.install };
  if (node !== undefined) view.node = nodeView(node, live, facts.agents);
  if (nodeOnline && live.resources !== undefined) view.resources = live.resources;
  if (device.last_seen_at !== null) view.last_seen_at = device.last_seen_at;
  return view;
}

function nodeView(node: NodeRecord, live: NodeLive, agents: readonly DeviceAgent[]): NonNullable<Device["node"]> {
  const view: NonNullable<Device["node"]> = { host_id: node.host_id, version: node.version, online: live.online, agents: agentsInPickerOrder(live.agents ?? agents) };
  if (live.last_seen_at !== undefined) view.last_seen_at = live.last_seen_at;
  if (live.agent_files !== undefined) view.agent_files = live.agent_files;
  if (live.online && live.login_keychain) view.login_keychain = live.login_keychain;
  if (live.update !== undefined) view.update = live.update;
  if (live.update_error !== undefined) view.update_error = live.update_error;
  if (live.outbox_error !== undefined) view.outbox_error = live.outbox_error;
  return view;
}

function clientView(c: ClientRecord, viewer: Viewer): Client {
  const view: Client = { id: c.id, kind: c.kind, app_version: c.app_version, paired_at: c.paired_at, online: c.online, current: c.id === viewer.client };
  if (c.last_seen_at !== null) view.last_seen_at = c.last_seen_at;
  return view;
}
