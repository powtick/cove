import type { StateCreator } from "zustand";
import { runDetached } from "../../../shared/detached";
import { startSetupOnHub, stopSetupOnHub } from "../data/device-web";
import { live } from "../data/live";
import { useSettings } from "../settings/store";
import type { Agent } from "../shared";
import { recordAction, useStore } from "../store";
import { machinesOf } from "./model";
import { type AgentInfo, type LoginHint, type OwnSetup, type SetupKind, settle } from "./setups";
import { runSample, stopSample, submitSample } from "./simulate";
import type { DevicesState } from "./store";

/*
 * Installing, updating and signing in to agents (modules §4): each asks the hub once, and from then on the node's
 * reports say how it goes. The sample runs the same way, with simulate.ts as the node.
 */

export interface SetupsState {
  /** Setups started from this window, by `setupKey`. */
  setups: Readonly<Record<string, OwnSetup>>;
  /** What sign-in terminals ask for, by session; only while they run, and only in this window. */
  loginHints: Readonly<Record<string, LoginHint>>;
  /** Failures closed in this window, by session. */
  closedSetups: Readonly<Record<string, true>>;
  /** The sample's terminals, by session. */
  sampleLines: Readonly<Record<string, readonly string[]>>;
  setUp(node: string, agent: AgentInfo, kind: SetupKind, quiet?: boolean): void;
  stopSetup(node: string, agent: AgentInfo): void;
  /** Close: the failure's output goes, and the row offers what it did before. */
  closeSetup(node: string, agent: AgentInfo): void;
  /** The sample's Submit; a real code is typed into the terminal. */
  submitCode(session: string): void;
}

export const setupKey = (node: string, agent: AgentInfo) => `${node}:${agent.id ?? agent.agent}`;

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

export const setupActions: StateCreator<DevicesState, [], [], SetupsState> = (set, get) => {
  const put = (key: string, own: OwnSetup | undefined) => set((s) => ({ setups: own === undefined ? without(s.setups, key) : { ...s.setups, [key]: own } }));
  return {
    setups: {},
    loginHints: {},
    closedSetups: {},
    sampleLines: {},
    setUp: (node, agent, kind, quiet = false) => {
      const key = setupKey(node, agent);
      recordAction({ action: `agent/${kind}`, machine: node, agent: agent.agent as Agent });
      const own: OwnSetup = { kind, quiet, state: "running", ...(agent.finished === undefined ? {} : { before: agent.finished }) };
      put(key, own);
      if (!live) return put(key, { ...own, session: runSample(set, node, agent.agent, kind, get().outcome) });
      runDetached(
        "agent.setup",
        startSetupOnHub(node, agent.id ?? agent.agent, kind).then((session) => {
          if (get().setups[key] !== own) return;
          put(key, session === undefined ? undefined : { ...own, session });
          // A command that ends at once has ended before the hub's answer.
          settleSetups();
        }),
      );
    },
    stopSetup: (node, agent) => {
      const key = setupKey(node, agent);
      const own = get().setups[key];
      const { setup } = agent;
      const session = setup?.session ?? own?.session;
      if (session === undefined) return;
      const seen = setup ? agent.checkedAt : own?.seen;
      put(key, {
        kind: setup?.kind ?? own?.kind ?? "install",
        quiet: own?.quiet ?? true,
        session,
        state: "stopping",
        ...(agent.finished === undefined ? {} : { before: agent.finished }),
        ...(seen === undefined ? {} : { seen }),
      });
      if (!live) return stopSample(session);
      runDetached(
        "agent.stop",
        stopSetupOnHub(node, session).then((stopped) => {
          const now = get().setups[key];
          if (!stopped && now?.session === session && now.state === "stopping") put(key, { ...now, state: "running" });
        }),
      );
    },
    closeSetup: (node, agent) => {
      put(setupKey(node, agent), undefined);
      const { failed } = agent;
      if (failed) set((s) => ({ closedSetups: { ...s.closedSetups, [failed.session]: true } }));
    },
    submitCode: submitSample,
  };
};

let store: { getState(): DevicesState; setState(patch: Partial<DevicesState>): void } | undefined;

/** Lets go of what the nodes' reports say is over. */
function settleSetups(): void {
  if (store === undefined) return;
  const offline = new Set(useStore.getState().snap.machines.flatMap((m) => (m.status === "offline" ? [m.id] : [])));
  const agents = Object.entries(machinesOf(useSettings.getState().data)).flatMap(([node, info]) => info.agents.map((agent) => ({ key: setupKey(node, agent), agent, away: offline.has(node) })));
  const before = store.getState();
  const next = settle(before, agents);
  if (next !== before) store.setState(next);
}

/** Follows the nodes' reports, and the sign-in links and codes the hub sends this window. */
export function watchSetups(devices: NonNullable<typeof store>): void {
  store = devices;
  useSettings.subscribe((s, prev) => {
    if (s.data !== prev.data) settleSetups();
  });
  live?.onLoginHint((_hub, { session, url, code }) => {
    const before = devices.getState().loginHints[session];
    // The first link is the sign-in page; one that comes with a code is the page for that code.
    const link = code === undefined ? (before?.link ?? url) : (url ?? before?.link);
    const hint = { ...before, ...(link === undefined ? {} : { link }), ...(code === undefined ? {} : { code }) };
    devices.setState({ loginHints: { ...devices.getState().loginHints, [session]: hint } });
  });
}
