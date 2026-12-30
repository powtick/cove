import type { StateCreator } from "zustand";
import { type Round, type Step, UPDATED_MS } from "../data/update-rounds";
import { useSettings } from "../settings/store";
import { recordAction, useStore } from "../store";
import { machinesOf } from "./model";
import type { AgentInfo, LoginHint } from "./setups";
import type { DevicesState, Outcome } from "./store";

/*
 * What the hub would run in the prototype (modules §4): a round of Update All and the agents' setups.
 * Each step takes a moment; how they end follows the dev panel's outcome (`?outcome=`). `still=1` holds
 * what would fade on its own, so a screenshot or a check can look at it.
 */

type Part<T> = StateCreator<DevicesState, [], [], T>;

/** One step of a round or a setup. */
const STEP = 900;
const still = new URLSearchParams(location.search).has("still");

type Machines = Record<string, { node: string; agents: { agent: string; installed?: boolean; version: string; logged_in: boolean | null }[] }>;
type Hubs = Record<string, { hub_version: string; checking?: boolean; check_failed?: boolean }>;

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
      errors: fails ? { [fails]: "download_failed" } : {},
      done: (get().rounds[domain]?.done ?? 0) + nodes.length - failed,
      failed,
      state: failed > 0 ? "failed" : "done",
    });
    // A round that went well fades from the cards after a moment; one with failures stays for Retry.
    if (failed === 0 && !still) later(UPDATED_MS, () => set((s) => ({ rounds: Object.fromEntries(Object.entries(s.rounds).filter(([id]) => id !== domain)) })));
  });
}

export const rounds: Part<Pick<DevicesState, "checkUpdates" | "updateAll">> = (set, get) => ({
  checkUpdates: (domain) => {
    recordAction({ action: "update/check", domain });
    const data = useSettings.getState().data;
    const hub = (data.domains as Hubs)[domain];
    if (!hub || hub.checking) return;
    useSettings.setState({ data: { ...data, domains: { ...(data.domains as Hubs), [domain]: { ...hub, checking: true } } } });
    later(STEP, () => {
      useSettings.setState((s) => {
        const hubs = s.data.domains as Hubs;
        const current = hubs[domain];
        if (!current?.checking) return s;
        return { data: { ...s.data, domains: { ...hubs, [domain]: { ...current, checking: false, check_failed: false } } } };
      });
    });
  },
  updateAll: (domain, retry = false) => {
    const data = useSettings.getState().data;
    const version = data.latest_node;
    const hubBehind = (data.domains as Hubs)[domain]?.hub_version !== version;
    const nodes = behind(domain, version).online;
    recordAction({ action: retry ? "update/retry" : "update/start", domain });
    set((s) => ({
      rounds: { ...s.rounds, [domain]: { hub: hubBehind ? "updating" : null, nodes: {}, errors: {}, total: (hubBehind ? 1 : 0) + nodes.length, done: 0, failed: 0, state: "running" } },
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

type SetupKind = AgentSetup["kind"];
type AgentSetup = NonNullable<AgentInfo["setup"]>;

interface SampleAgent {
  /** What its commands print. */
  readonly install: readonly string[];
  readonly update: readonly string[];
  readonly login: readonly string[];
  /** Each takes its own time, so that all at once shows every row moving on its own. */
  readonly steps: number;
  /** The version an install brings when the sample names none. */
  readonly version: string;
  readonly hint: LoginHint;
  readonly pastesCode?: true;
  /** The one that fails when the dev panel's outcome is a failure, with what it says last. */
  readonly fails?: string;
}

/** The three agents' setups, in the words their own commands print. */
const SAMPLE: Readonly<Record<string, SampleAgent>> = {
  claude: {
    install: ["$ curl -fsSL https://claude.ai/install.sh | bash", "Setting up Claude Code..."],
    update: ["$ claude update", "Checking for updates to latest version...", "New version available", "Installing update..."],
    login: [
      "$ claude auth login",
      "Opening browser to sign in…",
      "If the browser didn't open, visit:",
      "https://claude.ai/oauth/authorize?code=true&client_id=sample",
      "Paste code here if prompted >",
    ],
    steps: 2,
    version: "2.4.1",
    hint: { link: "https://claude.ai/oauth/authorize?code=true&client_id=sample" },
    pastesCode: true,
  },
  codex: {
    install: ["$ npm install -g @openai/codex"],
    update: ["$ codex update", "Updating Codex via `npm install -g @openai/codex`..."],
    login: [
      "$ codex login --device-auth",
      "1. Open this link in your browser and sign in",
      "   https://auth.openai.com/codex/device",
      "",
      "2. Enter this one-time code (expires in 15 minutes)",
      "   K7QM-2XRPT",
    ],
    steps: 3,
    version: "0.99.0",
    hint: { link: "https://auth.openai.com/codex/device", code: "K7QM-2XRPT" },
  },
  agy: {
    install: ["$ curl -fsSL https://antigravity.google/cli/install.sh | bash", "✓ Platform detected: linux_amd64", "⠋ Querying release repository..."],
    update: ["$ agy update", "Updating..."],
    login: [
      "$ agy login --no-browser",
      "Open this URL in a browser to sign in with Google:",
      "https://accounts.google.com/o/oauth2/auth?client_id=sample",
      "",
      "Paste the authorization code (or full callback URL) and press Enter:",
    ],
    steps: 4,
    version: "1.5.30",
    hint: { link: "https://accounts.google.com/o/oauth2/auth?client_id=sample" },
    pastesCode: true,
    fails: "Fatal: Could not connect to the release server to download the manifest. Please check your internet connection or firewall settings.",
  },
};

let sessions = 0;

/** Changes one agent of the sample, as its node's next report would. */
function report(match: (agent: AgentInfo, node: string) => boolean, change: (agent: AgentInfo) => AgentInfo): void {
  useSettings.setState((s) => {
    const machines = Object.entries(machinesOf(s.data)).map(([node, m]) => [node, { ...m, agents: m.agents.map((a) => (match(a, node) ? change(a) : a)) }]);
    return { data: { ...s.data, machines: Object.fromEntries(machines) } };
  });
}

/** A setup's program is gone, and the agent is as it was. */
function ended({ setup, ...agent }: AgentInfo): AgentInfo {
  return setup ? { ...agent, finished: setup.session } : agent;
}

/** What the node finds once a setup is done. */
function finished(before: AgentInfo): AgentInfo {
  const { setup } = before;
  const { failed: _failed, latest, ...agent } = ended(before);
  if (setup?.kind === "login") return { ...agent, ...(latest ? { latest } : {}), logged_in: true };
  return { ...agent, installed: true, version: latest ?? SAMPLE[agent.agent]?.version ?? agent.version };
}

/** Runs a setup of the sample; its session. */
export function runSample(set: Set, node: string, name: string, kind: SetupKind, outcome: Outcome): string {
  const session = `setup-${++sessions}`;
  const sample = SAMPLE[name];
  const lines = sample?.[kind] ?? [];
  const running = (agent: AgentInfo) => agent.setup?.session === session;
  set((s) => ({ sampleLines: { ...s.sampleLines, [session]: lines }, ...(kind === "login" && sample ? { loginHints: { ...s.loginHints, [session]: sample.hint } } : {}) }));
  report(
    (a, at) => at === node && a.agent === name,
    ({ failed: _failed, ...a }) => ({ ...a, setup: { kind, session, ...(kind === "login" && sample?.pastesCode ? { pastesCode: true } : {}) } }),
  );
  // A sign-in waits for the person: it ends with Submit or Stop.
  if (kind === "login" || still) return session;
  later(STEP * (sample?.steps ?? 1), () => {
    if (outcome === "ok" || sample?.fails === undefined) return report(running, finished);
    const all = [...lines, sample.fails];
    set((s) => ({ sampleLines: { ...s.sampleLines, [session]: all } }));
    report(running, (a) => ({ ...ended(a), failed: { kind, session, output: all.join("\n") } }));
  });
  return session;
}

export function stopSample(session: string): void {
  report((a) => a.setup?.session === session, ended);
}

export function submitSample(session: string): void {
  report((a) => a.setup?.session === session, finished);
}
