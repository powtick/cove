// Per-domain ABP `hosts/list` and `hosts/changed` cache: reads available agents and their
// `bridge.lifecycle@1` launch configuration dynamically without branching on agent names.

import { ConfigOptionSchema, capabilityParams, type HostInfo, HostInfoSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { create, useStore as useZustand } from "zustand";
import { createStore } from "zustand/vanilla";
import { configItemOf, withModelEfforts } from "./config-pills";
import type { HubData, HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import type { SessionConfigItem } from "./timeline";
import { unscoped } from "./view";

const LifecycleAgentSchema = z.object({
  id: z.string().min(1),
  config: z.array(ConfigOptionSchema).optional(),
});

const LifecycleParamsSchema = z.object({
  agents: z.array(LifecycleAgentSchema).optional(),
});

const HostsListResultSchema = z.object({
  hosts: z.array(HostInfoSchema),
});

export interface HostAgent {
  readonly id: string;
  readonly config: readonly SessionConfigItem[];
}

export interface HostRecord {
  /** The host's id in `hosts/list`: a device's node names it (`node.host_id`). */
  readonly hostId: string;
  readonly agents: readonly HostAgent[];
}

/** Projects one ABP `HostInfo` into the launch view model read by the new-session screen. */
export function parseHostInfo(host: HostInfo): HostRecord {
  const lifecycle = LifecycleParamsSchema.safeParse(capabilityParams(host.capabilities ?? {}, "bridge.lifecycle", 1));
  const rawAgents = lifecycle.success ? (lifecycle.data.agents ?? []) : [];
  const agents = rawAgents.map((a) => ({ id: a.id, config: (a.config ?? []).map(configItemOf) }));
  return {
    hostId: host.host.id,
    agents,
  };
}

/** Calls ABP `hosts/list` on one domain and returns host records keyed by host id. */
export async function fetchDomainHosts(runtime: HubDataRuntime, hubId: string): Promise<Record<string, HostRecord>> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const raw = await link.command({ method: "hosts/list", params: {} });
  const parsed = HostsListResultSchema.safeParse(raw);
  if (!parsed.success) throw new CoveError("bad_response", { method: "hosts/list" });
  const out: Record<string, HostRecord> = {};
  for (const host of parsed.data.hosts) {
    const rec = parseHostInfo(host);
    out[rec.hostId] = rec;
  }
  return out;
}

interface HostsState {
  readonly byHub: Readonly<Record<string, Readonly<Record<string, HostRecord>>>>;
  setHubHosts(hubId: string, hosts: Readonly<Record<string, HostRecord>>): void;
  upsertHost(hubId: string, host: HostRecord): void;
  clearDomain(hubId: string): void;
  reset(): void;
}

export const useHostsState = create<HostsState>()((set) => ({
  byHub: {},
  setHubHosts: (hubId, hosts) => set((s) => ({ byHub: { ...s.byHub, [hubId]: hosts } })),
  upsertHost: (hubId, host) => set((s) => ({ byHub: { ...s.byHub, [hubId]: { ...s.byHub[hubId], [host.hostId]: host } } })),
  clearDomain: (hubId) =>
    set((s) => {
      if (!(hubId in s.byHub)) return s;
      const { [hubId]: _gone, ...byHub } = s.byHub;
      return { byHub };
    }),
  reset: () => set({ byHub: {} }),
}));

/** Refreshes `hosts/list` for a ready domain and stores the result in `useHostsState`. */
export async function refreshDomainHosts(runtime: HubDataRuntime | null, hubId: string): Promise<void> {
  if (!runtime?.link(hubId)?.ready) return;
  try {
    const hosts = await fetchDomainHosts(runtime, hubId);
    useHostsState.getState().setHubHosts(hubId, hosts);
  } catch {
    // Domain may have gone down while listing; the next `ready` refreshes again.
  }
}

/**
 * The agents a host launches (`bridge.lifecycle@1`), from one domain's `hosts/list`. A device's host is the one its
 * node is (`node.host_id`), not the one named like the device or its id.
 */
export function hostAgentsFor(hosts: Readonly<Record<string, HostRecord>> | undefined, hostId: string | undefined): readonly HostAgent[] {
  return (hostId ? hosts?.[hostId]?.agents : undefined) ?? NO_AGENTS;
}

const NO_AGENTS: readonly HostAgent[] = [];
const NO_CONFIG: readonly SessionConfigItem[] = [];
const NO_HUB = createStore<HubData>()(() => ({ started: false, order: [], domains: {} }));

/**
 * What a device launches an agent with (`bridge.lifecycle@1`), by the device's key as the screens have it and the
 * agent's ABP id; none while either is unknown. Read again when the device (its host) or the host's agents change.
 */
export function useLaunchOptions(runtime: HubDataRuntime | null, machine: string, agent: string | undefined) {
  const key = unscoped(machine);
  const node = useZustand(runtime?.store ?? NO_HUB, (s) => (key ? s.domains[key.hub]?.data.devices[key.id]?.node : undefined));
  const record = node?.agents.find((a) => a.agent === agent);
  const options = useHostsState((s) => (key && agent ? hostAgentsFor(s.byHub[key.hub], node?.host_id).find((a) => a.id === agent)?.config : undefined)) ?? NO_CONFIG;
  return { config: withModelEfforts(options, record?.models), record };
}

/** Handles `hosts/changed` engine outputs to keep launch agents live-updated. */
export function applyHostChanged(hubId: string, host: HostInfo): void {
  useHostsState.getState().upsertHost(hubId, parseHostInfo(host));
}
