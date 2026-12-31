import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionStateSchema } from "@agent-bridge/protocol";
import { COVE_EXT, SETTING_DEFAULTS, SHARED_CONSTANTS } from "@cove/backend/ops";
import { attentionOf } from "../../design/fixtures/attention.js";
import settingsJson from "../../design/fixtures/settings.json";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { startHubData } from "../src/renderer/src/data/hub";
import { localDevices, phaseOf, scoped, sessionOf, settingsOf, snapshotOf, unscoped } from "../src/renderer/src/data/view";
import { agentOf } from "../src/shared/agents";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const NOW = "2026-12-07T12:00:00.000Z";

/** The hub data of one mock domain, connected or not. */
async function hubData(connect = true) {
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  if (!connect) wire.drop();
  return { runtime, hub: runtime.store.getState(), wire };
}

describe("the screens' view of the hub data", () => {
  test("every domain, its nodes, its worktrees and its sessions, with ids scoped by the hub", async () => {
    const { hub } = await hubData();
    const snap = snapshotOf(hub, NOW, "Asia/Shanghai");
    const entry = hub.domains[HUB_ID];
    if (!entry) throw new Error("no domain");
    expect(snap.domains).toEqual([{ id: HUB_ID, name: entry.data.domain?.name ?? "", topicRepos: { max: SHARED_CONSTANTS.topic_repos_max, noteMax: SHARED_CONSTANTS.topic_repo_note_max_chars } }]);
    const nodes = Object.values(entry.data.devices).filter((d) => d.node);
    expect(snap.machines.map((m) => m.id).sort()).toEqual(nodes.map((d) => scoped(HUB_ID, d.id)).sort());
    for (const m of snap.machines) expect(m.status === "offline").toBe(nodes.find((d) => scoped(HUB_ID, d.id) === m.id)?.node?.online === false);
    expect(snap.sessions.length + snap.archived.length).toBe(Object.keys(entry.data.sessions).length);
    for (const s of snap.sessions) {
      expect(unscoped(s.id)?.hub).toBe(HUB_ID);
      expect(snap.machines.some((m) => m.id === s.machine) || !nodes.length).toBe(true);
      expect(s.repo).not.toBe("");
    }
    const opened = snap.sessions.map((s) => s.opened_at);
    expect(opened).toEqual([...opened].sort());
    expect(snap.worktrees.length).toBeGreaterThan(0);
    for (const ws of Object.values(entry.data.workspaces)) {
      for (const wt of ws.worktrees) expect(snap.worktrees).toContainEqual(expect.objectContaining({ machine: scoped(HUB_ID, ws.device), project: ws.id, id: wt.id, path: wt.path }));
    }
  });

  test("an adopted agent identifies its own hub's shell even if another hub has the same id", async () => {
    const { hub } = await hubData();
    const row = Object.values(hub.domains[HUB_ID]!.data.sessions)[0]!;
    const summary = { ...row.summary, ext: { [COVE_EXT]: { shell_session: "same" } } };
    expect(sessionOf(HUB_ID, { ...row, summary }, []).shell_session).toBe(scoped(HUB_ID, "same"));
    expect(sessionOf("other", { ...row, summary }, []).shell_session).toBe("other/same");
    expect(sessionOf(HUB_ID, { ...row, summary: { ...summary, ext: { [COVE_EXT]: { shell_session: 4 } } } }, []).shell_session).toBeUndefined();
  });

  test("background activity affects the sidebar without making the foreground busy or red", async () => {
    const { hub } = await hubData();
    const [row] = Object.values(hub.domains[HUB_ID]!.data.sessions);
    if (!row) throw new Error("no session");
    const summary = { ...row.summary, state: SessionStateSchema.parse({ presence: "live", activity: "idle", since: NOW, fresh: true }) };
    const base = { ...row, summary, seen_at: NOW };
    const running = sessionOf(HUB_ID, { ...base, background: { count: 2, status: "failed" } }, []);
    expect(running.phase).toBe("stopped");
    expect(attentionOf(running)).toBe("working");
    expect(attentionOf(sessionOf(HUB_ID, { ...base, background: { count: 0, status: "waiting" } }, []))).toBe("needs_you");
    expect(attentionOf(sessionOf(HUB_ID, { ...base, background: { count: 0, status: "failed" } }, []))).toBe(attentionOf(sessionOf(HUB_ID, base, [])));
    expect(sessionOf(HUB_ID, { ...base, archived_at: NOW, background: { count: 2, status: "waiting" } }, []).phase).toBe("stopped");
  });

  test("a session follows its shared title and never uses the latest prompt as its name", async () => {
    const { hub } = await hubData();
    const [row] = Object.values(hub.domains[HUB_ID]!.data.sessions);
    if (!row) throw new Error("no session");
    const { title: _, title_source: _source, ext: _ext, ...base } = row.summary;
    const summary = { ...base, last_turn: { status: "completed" as const, prompt: "Most recent question" } };
    expect(sessionOf(HUB_ID, { ...row, summary }, []).title).toBe("");
    for (const [titleSource, title] of [
      ["auto", "First question"],
      ["agent", "Thread name"],
      ["user", "My title"],
    ] as const) {
      expect(sessionOf(HUB_ID, { ...row, summary: { ...summary, title, title_source: titleSource } }, [])).toMatchObject({ title, title_source: titleSource });
    }
  });

  test("a domain with no ready link is unreachable: its sessions stay, their state unknown", async () => {
    const { hub } = await hubData(false);
    const snap = snapshotOf(hub, NOW, "UTC");
    expect(snap.domains[0]?.hub).toBe("unreachable");
    expect(snap.sessions.length).toBeGreaterThan(0);
  });

  test("a domain whose hub and this App cannot talk says which one has to be updated (states.md §2)", async () => {
    const { hub } = await hubData(false);
    const entry = hub.domains[HUB_ID];
    if (!entry) throw new Error("no domain");
    const as = (state: typeof entry.state, refused?: typeof entry.refused) =>
      snapshotOf({ ...hub, domains: { [HUB_ID]: { ...entry, state, ...(refused ? { refused } : {}) } } }, NOW, "UTC").domains[0]?.hub;
    expect(as({ kind: "outdated", min_version: "9.0.0" })).toBe("client_outdated");
    expect(as({ kind: "hub_outdated", hub_version: "0.0.9", retry_at: 0 })).toBe("hub_outdated");
    expect(as(entry.state, { name: "client_outdated", data: {} })).toBe("client_outdated");
  });

  test("devices: the hub, the nodes with their agents, every device and the paired clients", async () => {
    const { hub } = await hubData();
    const data = settingsOf(hub, structuredClone(settingsJson.empty), "0.1.0");
    const entry = hub.domains[HUB_ID];
    if (!entry) throw new Error("no domain");
    const devices = Object.values(entry.data.devices);
    const hubDevice = devices.find((d) => d.is_hub);
    expect(data.domains[HUB_ID]).toMatchObject({ hub: { device: scoped(HUB_ID, hubDevice?.id ?? "") }, fingerprint: entry.data.domain?.fingerprint });
    expect(Object.keys(data.devices).sort()).toEqual(devices.map((d) => scoped(HUB_ID, d.id)).sort());
    expect(Object.keys(data.machines).length).toBe(devices.filter((d) => d.node).length);
    expect(data.clients[HUB_ID]).toHaveLength(devices.reduce((n, d) => n + d.clients.length, 0));
    expect(data.pair).toEqual({ code: "", join: "" });
    expect([...localDevices(hub)].every((id) => unscoped(id)?.hub === HUB_ID)).toBe(true);
  });

  test("devices use the localized name for a known mark and the reported name for a new agent", async () => {
    const { hub } = await hubData();
    const entry = hub.domains[HUB_ID];
    if (!entry) throw new Error("no domain");
    const node = Object.values(entry.data.devices).find((d) => d.node?.agents.some((a) => a.agent === "agy"));
    const agent = node?.node?.agents.find((a) => a.agent === "agy");
    if (!node?.node || !agent) throw new Error("missing test agent");
    const agents = [
      { ...agent, name: "agy" },
      { ...agent, agent: "other", name: "New agent" },
    ];
    const devices = { ...entry.data.devices, [node.id]: { ...node, node: { ...node.node, agents } } };
    const domains = { [HUB_ID]: { ...entry, data: { ...entry.data, devices } } };
    const data = settingsOf({ ...hub, domains }, structuredClone(settingsJson.empty), "0.1.0");
    const machine = data.machines[scoped(HUB_ID, node.id)] as { agents: { agent: string; name?: string }[] };
    expect(machine.agents.map((a) => [a.agent, a.name])).toEqual([
      ["agy", undefined],
      ["shell", "New agent"],
    ]);
  });

  test("devices: a domain never backed up has no last backup; the attachment limit defaults to the contract's", async () => {
    const { hub } = await hubData();
    const entry = hub.domains[HUB_ID];
    const domain = entry?.data.domain;
    if (!entry || !domain) throw new Error("no domain");
    const { last: _last, ...backup } = domain.backup;
    const read = (d: typeof domain | undefined) =>
      settingsOf({ ...hub, domains: { [HUB_ID]: { ...entry, data: { ...entry.data, domain: d } } } }, structuredClone(settingsJson.empty), "0.1.0").domains[HUB_ID] as {
        backup: { last?: unknown };
        attachment_limit: number;
      };
    expect(read({ ...domain, backup }).backup.last).toBeUndefined();
    // Before the domain is read: the contract's default, not 0.
    expect(read(undefined).attachment_limit).toBe(SETTING_DEFAULTS.connection.attachment_max_bytes / 1024 ** 2);
  });

  test("agents without a mark of their own show as a terminal", () => {
    expect(agentOf("claude-code")).toBe("claude");
    expect(agentOf("codex")).toBe("codex");
    expect(agentOf("agy")).toBe("agy");
    expect(agentOf("shell")).toBe("shell");
    expect(agentOf("something-new")).toBe("shell");
  });
});

interface StatusCase {
  id: string;
  input: { state: unknown; last_activity_at: string; seen_at: string | null; device_online: boolean; hub_reachable: boolean; archived: boolean };
  expected: { attention: string };
}

describe("the state dots follow the shared cases (design/usecases/session-status.json)", () => {
  const file = JSON.parse(readFileSync(join(import.meta.dir, "../../design/usecases/session-status.json"), "utf8")) as { cases: StatusCase[] };
  for (const c of file.cases) {
    test(c.id, () => {
      const state = SessionStateSchema.parse(c.input.state);
      const phase = phaseOf(state);
      const since = phase === "stopped" ? c.input.last_activity_at : state.since;
      const offline = !c.input.device_online || !c.input.hub_reachable;
      const session = {
        id: c.id,
        machine: "m",
        repo: "r",
        branch: "b",
        agent: "claude" as const,
        title: "",
        phase,
        since,
        backgroundCount: state.background?.count ?? 0,
        opened_at: since,
        ...(c.input.seen_at ? { seen_at: c.input.seen_at } : {}),
      };
      const attention: string = c.input.archived || offline ? "idle" : attentionOf(session);
      expect(attention).toBe(c.expected.attention);
    });
  }
});
