import type { StateCreator } from "zustand";
import { type Round, type Step, UPDATED_MS } from "../data/update-rounds";
import { useSettings } from "../settings/store";
import type { Agent } from "../shared";
import { recordAction, useStore } from "../store";
import type { DevicesState, Setup } from "./store";

/*
 * What the hub would run in the prototype (modules §4): a round of Update All and an agent's setup terminal.
 * Each step takes a moment; how they end follows the dev panel's outcome (`?outcome=`). `still=1` holds
 * what would fade on its own, so a screenshot or a check can look at it.
 */

type Part<T> = StateCreator<DevicesState, [], [], T>;

/** One step of a round or a setup. */
const STEP = 900;
const still = new URLSearchParams(location.search).has("still");

type Machines = Record<string, { node: string; agents: { agent: string; installed?: boolean; version: string; logged_in: boolean | null }[] }>;
type Hubs = Record<string, { hub_version: string }>;

const later = (ms: number, run: () => void) => {
  setTimeout(run, ms);
};

/** The nodes of `domain` behind `version`: all of them (the confirmation counts them), and the online ones the round updates. */
export function behind(domain: string, version: string): { all: string[]; online: string[] } {
  const machines = useSettings.getState().data.machines as Machines;
  const nodes = useStore.getState().snap.machines.filter((m) => m.domain === domain && machines[m.id] && machines[m.id]?.node !== version);
  return { all: nodes.map((m) => m.id), online: nodes.filter((m) => m.status !== "offline").map((m) => m.id) };
}

type Set = Parameters<Part<unknown>>[0];
type Get = Parameters<Part<unknown>>[1];

/** The sample's versions after an update: the hub's, and each node's but the one that failed. */
function settle(domain: string, version: string, nodes: readonly string[], hub: boolean, except?: string): void {
  useSettings.setState((s) => {
    const machines = { ...(s.data.machines as Machines) };
    for (const id of nodes) if (id !== except && machines[id]) machines[id] = { ...(machines[id] as Machines[string]), node: version };
    const domains = s.data.domains as Hubs;
    const hubs = hub ? { ...domains, [domain]: { ...(domains[domain] as Hubs[string]), hub_version: version } } : domains;
    return { data: { ...s.data, machines, domains: hubs } };
  });
}

/** The second half of a round: every online node behind at once; with the `node` outcome the first of them fails. */
function pushNodes(set: Set, get: Get, domain: string, version: string, nodes: readonly string[]): void {
  const put = (patch: Partial<Round>) => set((s) => (s.rounds[domain] ? { rounds: { ...s.rounds, [domain]: { ...(s.rounds[domain] as Round), ...patch } } } : s));
  const fails = get().outcome === "node" ? nodes[0] : undefined;
  put({ nodes: Object.fromEntries(nodes.map((id) => [id, "updating" as Step])) });
  later(STEP, () => {
    settle(domain, version, nodes, false, fails);
    const failed = fails ? 1 : 0;
    put({
      nodes: Object.fromEntries(nodes.map((id) => [id, id === fails ? "failed" : "updated"])),
      done: (get().rounds[domain]?.done ?? 0) + nodes.length - failed,
      failed,
      state: failed > 0 ? "failed" : "done",
    });
    // A round that went well fades from the cards after a moment; one with failures stays for Retry.
    if (failed === 0 && !still) later(UPDATED_MS, () => set((s) => ({ rounds: Object.fromEntries(Object.entries(s.rounds).filter(([id]) => id !== domain)) })));
  });
}

export const rounds: Part<Pick<DevicesState, "updateAll">> = (set, get) => ({
  updateAll: (domain, retry = false) => {
    const data = useSettings.getState().data;
    const version = data.latest_node;
    const hubBehind = (data.domains as Hubs)[domain]?.hub_version !== version;
    const nodes = behind(domain, version).online;
    recordAction({ action: retry ? "update/retry" : "update/start", domain });
    set((s) => ({
      rounds: { ...s.rounds, [domain]: { hub: hubBehind ? "updating" : null, nodes: {}, total: (hubBehind ? 1 : 0) + nodes.length, done: 0, failed: 0, state: "running" } },
    }));
    if (!hubBehind) {
      pushNodes(set, get, domain, version, nodes);
      return;
    }
    later(STEP, () => {
      const round = get().rounds[domain];
      if (!round) return;
      // The hub first: if it fails it goes back to the version it ran, and not one node is touched.
      if (get().outcome === "hub") {
        set((s) => ({ rounds: { ...s.rounds, [domain]: { ...round, hub: "failed", failed: 1, state: "failed" } } }));
        return;
      }
      settle(domain, version, [], true);
      set((s) => ({ rounds: { ...s.rounds, [domain]: { ...round, hub: "updated", done: 1 } } }));
      pushNodes(set, get, domain, version, nodes);
    });
  },
});

/** What a setup terminal shows as it runs (sample output). */
const OUTPUT: Record<Setup["kind"], string[]> = {
  install: ["$ cove-agent-setup install", "Resolving the latest release…", "Downloading 41.2 MB", "Verifying signature… ok", "Installing to ~/.local/bin"],
  login: ["$ cove-agent-setup login", "Open this link to sign in:", "https://login.example.com/device?code=K7QM-2XRP", "Waiting for the browser…"],
};
const FAILED: Record<Setup["kind"], string> = { install: "error: the download was interrupted", login: "error: the sign-in was cancelled" };
const LOGIN_LINK = "https://login.example.com/device?code=K7QM-2XRP";

export const setups: Part<Pick<DevicesState, "setUp" | "dropSetup">> = (set, get) => ({
  setUp: (node, agent, kind) => {
    const key = `${node}:${agent}`;
    recordAction({ action: kind === "install" ? "agent/install" : "agent/login", machine: node, agent: agent as Agent });
    const lines = OUTPUT[kind];
    set((s) => ({ setups: { ...s.setups, [key]: { kind, state: kind === "login" ? "waiting" : "running", lines: lines.slice(0, 2), ...(kind === "login" ? { link: LOGIN_LINK } : {}) } } }));
    const alive = () => get().setups[key];
    later(STEP, () => {
      const cur = alive();
      if (!cur) return;
      set((s) => ({ setups: { ...s.setups, [key]: { ...cur, lines } } }));
      later(STEP, () => {
        const now = alive();
        if (!now || still) return;
        if (get().outcome !== "ok") {
          set((s) => ({ setups: { ...s.setups, [key]: { ...now, state: "failed", lines: [...now.lines, FAILED[kind]] } } }));
          return;
        }
        // Done: the terminal folds away, the node probes again and the row shows what it found.
        const machines = useSettings.getState().data.machines as Machines;
        const m = machines[node];
        if (m) {
          const agents = m.agents.map((a) => (a.agent === agent ? { ...a, installed: true, version: a.version || "1.4.2", logged_in: kind === "login" ? true : a.logged_in } : a));
          useSettings.setState((s) => ({ data: { ...s.data, machines: { ...machines, [node]: { ...m, agents } } } }));
        }
        get().dropSetup(node, agent);
      });
    });
  },
  dropSetup: (node, agent) => set((s) => ({ setups: Object.fromEntries(Object.entries(s.setups).filter(([k]) => k !== `${node}:${agent}`)) })),
});
