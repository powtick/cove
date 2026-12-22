// Installing, updating and signing in to agents from the device drawer: what a row shows from its node's report and
// what this window did, the calls to the hub, and the setup terminal's own attachment (design/modules.md §4).
import { describe, expect, test } from "bun:test";
import type { ClientOutput } from "@agent-bridge/client";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import settingsJson from "../../design/fixtures/settings.json";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { startSetupOp, stopSetupOp } from "../src/renderer/src/data/device-ops";
import { startHubData } from "../src/renderer/src/data/hub";
import { SetupTerminal, type SetupTerminalHost } from "../src/renderer/src/data/setup-terminal";
import { scoped, settingsOf } from "../src/renderer/src/data/view";
import { type AgentInfo, type OwnSetup, offerOf, settle, setupView } from "../src/renderer/src/devices/setups";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const base: AgentInfo = { agent: "claude", version: "2.1.355", installed: true, logged_in: true };
const missing: AgentInfo = { agent: "agy", version: "", installed: false, logged_in: null };
const own = (patch: Partial<OwnSetup> = {}): OwnSetup => ({ kind: "install", quiet: false, state: "running", session: "s1", ...patch });
const install = { kind: "install", session: "s1" } as const;
const failure = { kind: "install", session: "s1", output: "Fatal: no network" } as const;

describe("what an agent's row shows", () => {
  test("offers an install, an update when its node names a newer version, or nothing", () => {
    expect([offerOf(missing), offerOf({ ...base, latest: "2.1.356" }), offerOf(base)]).toEqual(["install", "update", null]);
  });

  test("a setup started alone shows its terminal; with all others, or from another client, it stays folded", () => {
    const running = { ...missing, setup: install };
    expect(setupView(running, own(), {})).toMatchObject({ state: "running", under: "terminal", session: "s1" });
    expect(setupView(running, own({ quiet: true }), {})).toMatchObject({ state: "running", under: null });
    expect(setupView(running, undefined, {})).toMatchObject({ state: "running", under: null });
    expect(setupView(running, own({ session: "older" }), {})).toMatchObject({ under: null });
  });

  test("a sign-in shows its terminal wherever it was started, with the field for a code when the page hands one back", () => {
    const view = setupView({ ...base, logged_in: false, setup: { kind: "login", session: "s2", pastesCode: true } }, undefined, {});
    expect(view).toMatchObject({ kind: "login", state: "running", under: "terminal", pastesCode: true });
  });

  test("before the hub answers, the row already says so, without a terminal", () => {
    const { session: _session, ...asked } = own();
    expect(setupView(missing, asked, {})).toMatchObject({ state: "running", under: null, session: undefined });
  });

  test("a failure opens its output, also in a window that did not start it, until it is closed", () => {
    const failed = { ...missing, failed: failure };
    expect(setupView(failed, undefined, {})).toMatchObject({ state: "failed", under: "output", output: "Fatal: no network" });
    expect(setupView(failed, own({ quiet: true, state: "ended" }), {})).toMatchObject({ under: "output" });
    expect(setupView(failed, own({ state: "ended" }), {})).toMatchObject({ under: "terminal" });
    expect(setupView(failed, undefined, { s1: true })).toBeNull();
  });
});

describe("what is left of a setup when its node reports again", () => {
  const NODE = "h/mac:agy";
  /** One report about one agent, with the window's own setup of it and the code its sign-in showed. */
  const after = (mine: OwnSetup, agent: AgentInfo, away = false) => {
    const kept = settle({ setups: { [NODE]: mine }, loginHints: { s1: { code: "K7QM-2XRPT" } } }, [{ key: NODE, agent, away }]);
    return { own: kept.setups[NODE], hint: kept.loginHints.s1, kept };
  };
  const signedOut = { ...base, logged_in: false };
  const login = own({ kind: "login" });

  test("goes on while it runs, and while nothing says that it is over", () => {
    const running = after(login, { ...signedOut, setup: { kind: "login", session: "s1" } });
    expect(running).toMatchObject({ own: login, hint: { code: "K7QM-2XRPT" } });
    // The hub has answered, but the node's report is still on its way.
    const kept = { setups: { [NODE]: login }, loginHints: {} };
    expect(settle(kept, [{ key: NODE, agent: signedOut, away: false }])).toBe(kept);
    // The last one that ended is the one before.
    expect(after(own({ kind: "login", before: "s0" }), { ...signedOut, finished: "s0" })).toMatchObject({ own: login, hint: { code: "K7QM-2XRPT" } });
  });

  test("is over when the node names it, or another than at the start, though its running was never reported", () => {
    const installed = { ...missing, installed: true, version: "1.6.2", finished: "s1" };
    expect(after(own(), installed)).toEqual({ own: undefined, hint: undefined, kept: { setups: {}, loginHints: {} } });
    expect(after(own({ session: "s9", before: "s0" }), installed).own).toBeUndefined();
    // It can also have ended before the hub answered.
    const { session: _session, ...asked } = own({ before: "s0" });
    expect(after(asked, { ...missing, finished: "s0" })).toMatchObject({ own: asked, hint: { code: "K7QM-2XRPT" } });
    expect(after(asked, installed)).toMatchObject({ own: undefined, hint: undefined });
    expect(after(own(), { ...missing, failed: failure, finished: "s1" }).own).toMatchObject({ state: "ended" });
    expect(after(own({ kind: "login", state: "stopping" }), { ...signedOut, finished: "s1" }).own).toBeUndefined();
  });

  test("a sign-in that ended signed out has failed, and its code is gone", () => {
    const { own: failed, hint } = after(login, { ...signedOut, finished: "s1" });
    expect(failed).toMatchObject({ state: "failed" });
    expect(hint).toBeUndefined();
    expect(setupView(signedOut, failed, {})).toMatchObject({ kind: "login", state: "failed", under: "terminal" });
    // Signed in some other way meanwhile.
    expect(setupView(base, failed, {})).toBeNull();
    expect(after(login, { ...base, finished: "s1" }).own).toBeUndefined();
    // A node that cannot tell reports no failure.
    expect(after(login, { ...base, logged_in: null, finished: "s1" }).own).toBeUndefined();
  });

  test("a node that goes away and comes back has not finished it", () => {
    const at = (time: string) => `2026-12-23T00:0${time}:00.000Z`;
    const running = { ...signedOut, checkedAt: at("1"), setup: { kind: "login", session: "s1" } } as const;
    const { setup: _setup, ...recorded } = running;
    const seen = after(login, running).own;
    expect(seen).toBeDefined();
    if (seen === undefined) return;
    expect(after(seen, recorded, true)).toMatchObject({ own: seen, hint: { code: "K7QM-2XRPT" } });
    // Back, but the hub still has only what it recorded.
    expect(after(seen, recorded)).toMatchObject({ own: seen, hint: { code: "K7QM-2XRPT" } });
    expect(after(seen, { ...running, checkedAt: at("2") })).toMatchObject({ own: login, hint: { code: "K7QM-2XRPT" } });
    // An older node names no finished setup: this one looked again after it had it running.
    expect(after(seen, { ...recorded, checkedAt: at("3") })).toMatchObject({ own: { state: "failed" }, hint: undefined });
  });
});

async function hub() {
  const wire = new MockWire([]);
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    await wire.settle();
    return promise;
  };
  const agent = (device: string, name: string) => {
    const machines = settingsOf(runtime.store.getState(), settingsJson.demo, "0.1.0").machines as Record<string, { agents: AgentInfo[] }>;
    return machines[scoped(HUB_ID, device)]?.agents.find((a) => a.id === name);
  };
  return { wire, runtime, run, agent };
}

describe("setups on a hub", () => {
  test("each is asked for once, reaches the row through the node's report, and joins one already running", async () => {
    const h = await hub();
    const device = MOCK_DEFAULTS.deviceBuildId;
    const session = await h.run(startSetupOp(h.runtime, HUB_ID, { device, agent: "claude-code", kind: "update" }, "r1"));
    expect(h.agent(device, "claude-code")?.setup).toEqual({ kind: "update", session });
    expect(await h.run(startSetupOp(h.runtime, HUB_ID, { device, agent: "claude-code", kind: "update" }, "r2"))).toBe(session);
    await h.run(stopSetupOp(h.runtime, HUB_ID, session));
    expect(h.agent(device, "claude-code")).toMatchObject({ finished: session });
    expect(h.agent(device, "claude-code")).not.toHaveProperty("setup");
    h.runtime.stop();
  });

  test("a kind of setup this version does not know shows as none", async () => {
    const h = await hub();
    const { data } = h.runtime.store.getState().domains[HUB_ID]!;
    const device = data.devices[MOCK_DEFAULTS.deviceBuildId]!;
    const agents = device.node!.agents.map((a) => ({ ...a, setup: { kind: "repair", session: "s1" }, failed_setup: { kind: "repair", session: "s0", output: "no" } }));
    const state = h.runtime.store.getState();
    const domain = state.domains[HUB_ID]!;
    const next = { ...state, domains: { [HUB_ID]: { ...domain, data: { ...data, devices: { [device.id]: { ...device, node: { ...device.node!, agents } } } } } } };
    const machines = settingsOf(next, settingsJson.demo, "0.1.0").machines as Record<string, { agents: AgentInfo[] }>;
    const shown = machines[scoped(HUB_ID, device.id)]!.agents;
    expect(shown.length).toBeGreaterThan(0);
    for (const agent of shown) expect(setupView(agent, undefined, {})).toBeNull();
    h.runtime.stop();
  });

  test("the links and codes of a sign-in started here reach the window", async () => {
    const h = await hub();
    const hints: unknown[] = [];
    h.runtime.onLoginHint((hubId, hint) => hints.push([hubId, hint]));
    const session = await h.run(startSetupOp(h.runtime, HUB_ID, { device: MOCK_DEFAULTS.deviceMiniId, agent: "agy", kind: "login" }, "r1"));
    await h.wire.settle();
    expect(hints).toEqual([[HUB_ID, { session, kind: "device_code", url: "https://auth.example.test/device", code: "COVE-4829" }]]);
    h.runtime.stop();
  });
});

/** A link that records what is asked of it; the terminal is on channel 7. */
function terminal(session = "s1") {
  const commands: unknown[] = [];
  const typed: string[] = [];
  let ready = true;
  const engines = new Set<(hub: string, output: ClientOutput) => void>();
  const stores = new Set<Parameters<SetupTerminalHost["store"]["subscribe"]>[0]>();
  const link = {
    get ready() {
      return ready;
    },
    engine: { terminalChannel: (session: string) => (session === "s1" ? 7 : undefined) },
    command: async (command: unknown) => {
      commands.push(command);
      return {};
    },
    terminalInput: (channel: number, bytes: Uint8Array) => {
      typed.push(`${channel}:${new TextDecoder().decode(bytes)}`);
    },
  };
  const domains = (up: boolean) => ({ domains: { h: { ready: up } } });
  const host: SetupTerminalHost = {
    link: () => link,
    onEngine: (listener) => {
      engines.add(listener);
      return () => engines.delete(listener);
    },
    store: {
      subscribe: (listener) => {
        stores.add(listener);
        return () => stores.delete(listener);
      },
    },
  };
  return {
    pty: new SetupTerminal(host, "h", session),
    commands,
    typed,
    listeners: () => engines.size + stores.size,
    output: (channel: number, text: string) => {
      for (const listener of engines) listener("h", { type: "terminal", channel, bytes: new TextEncoder().encode(text) });
    },
    connect: (up: boolean) => {
      const was = ready;
      ready = up;
      for (const listener of stores) listener(domains(up), domains(was));
    },
  };
}

describe("the setup terminal", () => {
  const display = { fg: "#000000", bg: "#ffffff", cursor: "#000000", cell: [8, 16] as [number, number] };

  test("draws what came since the last picture on a screen that comes up later, and only its own channel", () => {
    const t = terminal();
    const close = t.pty.open();
    t.output(8, "another session");
    expect(t.pty.drawn).toBe(false);
    t.output(7, "\u001bcpicture");
    expect(t.pty.drawn).toBe(true);
    t.output(7, " more");
    t.output(8, "another session");
    let screen = "";
    const off = t.pty.onScreen((bytes) => {
      screen += new TextDecoder().decode(bytes);
    });
    t.output(7, "!");
    expect(screen).toBe("\u001bcpicture more!");
    off();
    close();
    expect(t.listeners()).toBe(0);
    expect(t.commands.at(-1)).toEqual({ method: "terminal/detach", params: { session: "s1" } });
  });

  test("a code is typed as one line and entered on its own; nothing pasted with it presses a key", () => {
    const t = terminal();
    expect(t.pty.submit("  abc#de\u0003f\r\nrm -rf ~\n ")).toBe(true);
    expect(t.typed).toEqual(["7:abc#defrm -rf ~", "7:\r"]);
    // Not attached: nothing is typed, and the window is told so that the code stays in its field.
    const early = terminal("s2");
    expect(early.pty.submit("abc")).toBe(false);
    expect(early.typed).toEqual([]);
  });

  test("attaches again when the hub is back, takes the size once, and leaves it to whoever took it after", () => {
    const t = terminal();
    t.pty.open();
    t.pty.resize(46, 12, display);
    t.pty.resize(46, 12, display);
    t.pty.resize(50, 12, display);
    expect(t.commands).toMatchObject([{ method: "terminal/attach" }, { method: "terminal/take_control", params: { cols: 46, rows: 12 } }, { method: "terminal/resize", params: { cols: 50 } }]);
    t.connect(false);
    t.connect(true);
    expect(t.commands.at(-1)).toMatchObject({ method: "terminal/attach", params: { session: "s1" } });
  });
});
