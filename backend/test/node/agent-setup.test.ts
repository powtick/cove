// Installing, updating and signing in to agents on the node: newest versions, finding a fresh install without a
// restart, what a failed setup reports, and login links that survive the terminal (`docs/architecture/models.md` §2).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { utf8Encode } from "@agent-bridge/protocol";

import { AGENT_CATALOG, type AgentDescriptor } from "../../src/node/agents/catalog.js";
import { type LoginHint, LoginHintScanner } from "../../src/node/agents/login-hints.js";
import { AgentProber } from "../../src/node/agents/prober.js";
import { ProgramEnv } from "../../src/node/agents/program-env.js";
import { AgentSetupManager } from "../../src/node/agents/setup.js";
import { AgentVersions } from "../../src/node/agents/versions.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { SessionTerminals } from "../../src/node/terminal/sessions.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import { AGENT_SETUP_TAIL_CHARS, AGENT_VERSION_INTERVAL_MS, AGENT_VERSION_RETRY_MS } from "../../src/shared/constants.js";
import type { DeviceAgent } from "../../src/shared/schemas/device.js";
import { FakeClock, FakeScheduler, flushMicrotasks } from "./helpers.js";
import { FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const ALL = Object.values(AGENT_CATALOG);
const MISSING: CommandResult = { exitCode: 127, stdout: "", stderr: "", notFound: true };
const answer = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: "" });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function descriptor(id: string): AgentDescriptor {
  const found = AGENT_CATALOG[id];
  if (found === undefined) throw new Error(`no ${id} in the catalog`);
  return found;
}

describe("login hints", () => {
  const link = `https://claude.ai/oauth/authorize?code=true&client_id=${"abcdefghij".repeat(28)}`;
  // What `claude auth login` prints: the link as an OSC 8 hyperlink around its own text, and a prompt without a line break.
  const claude = `Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\u001b]8;;${link}\u0007\u001b[94m${link}\u001b[39m\u001b]8;;\u0007\r\nPaste code here if prompted > `;
  const urls = (hints: readonly LoginHint[]) => hints.map((hint) => hint.url);

  test("finds the same link wherever the output was cut in two", () => {
    for (let at = 1; at < claude.length; at++) {
      const scanner = new LoginHintScanner();
      expect(urls([...scanner.feed(claude.slice(0, at), 120), ...scanner.feed(claude.slice(at), 120)])).toEqual([link]);
    }
  });

  test("joins a link that a repainted screen broke at the terminal's width", () => {
    const rows = link.match(/.{1,120}/g) ?? [];
    expect(rows.length).toBeGreaterThan(2);
    const scanner = new LoginHintScanner();
    expect(urls(scanner.feed(`visit:\r\n${rows.join("\r\n")}\r\nPaste code > `, 120))).toEqual([link]);
    // A last row that is exactly full is complete once something else follows it.
    const full = link.slice(0, 240);
    expect(urls(new LoginHintScanner().feed(`${full.slice(0, 120)}\r\n${full.slice(120)}\r\nPaste code > `, 120))).toEqual([full]);
    // As wide as the terminal by chance: the prompt below is not part of the link.
    expect(urls(new LoginHintScanner().feed(`${link.slice(0, 120)}\r\nPaste code here if prompted > `, 120))).toEqual([link.slice(0, 120)]);
  });

  test("reads the link and the one-time code `codex login --device-auth` prints", () => {
    const output =
      "1. Open this link in your browser and sign in to your account\r\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\r\n\r\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\r\n   \u001b[94mK7QM-2XRPT\u001b[0m\r\n";
    expect(new LoginHintScanner().feed(output, 120)).toEqual([
      { kind: "url", url: "https://auth.openai.com/codex/device" },
      { kind: "device_code", url: "https://auth.openai.com/codex/device", code: "K7QM-2XRPT" },
    ]);
  });
});

describe("newest versions", () => {
  const CLAUDE = "https://downloads.claude.ai/claude-code-releases/latest";
  const CODEX = "https://registry.npmjs.org/@openai%2Fcodex/latest";
  const AGY = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json";

  function lookups(answers: Record<string, string | undefined>, settings?: unknown) {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const asked: string[] = [];
    let changes = 0;
    const versions = new AgentVersions({
      agents: ALL,
      fetchText: async (url) => {
        asked.push(url);
        return answers[url];
      },
      readConfig: async (path) => (path === ".claude/settings.json" ? settings : undefined),
      clock,
      scheduler,
      platform: "linux",
      arch: "x64",
    });
    versions.start(() => {
      changes += 1;
    });
    return { versions, scheduler, asked, changes: () => changes };
  }

  test("asks each vendor at start and every six hours, and reports only what changed", async () => {
    const answers: Record<string, string> = {
      [CLAUDE]: "2.1.356\n",
      [CODEX]: JSON.stringify({ name: "@openai/codex", version: "0.179.0" }),
      [AGY]: JSON.stringify({ version: "1.6.2", url: "https://x" }),
    };
    const { versions, scheduler, asked, changes } = lookups(answers);
    await flushMicrotasks();
    expect([...asked].sort()).toEqual([CLAUDE, AGY, CODEX].sort());
    expect(["claude-code", "codex", "agy", "shell"].map((id) => versions.latest(id))).toEqual(["2.1.356", "0.179.0", "1.6.2", undefined]);
    expect(changes()).toBe(3);

    asked.length = 0;
    await scheduler.advanceBy(AGENT_VERSION_INTERVAL_MS - 1);
    expect(asked).toEqual([]);
    answers[CLAUDE] = "2.1.357";
    await scheduler.advanceBy(1);
    expect(asked).toHaveLength(3);
    expect(versions.latest("claude-code")).toBe("2.1.357");
    expect(changes()).toBe(4);
    versions.stop();
  });

  test("follows the user's release channel, and falls back to the newest for one it does not know", async () => {
    const stable = "https://downloads.claude.ai/claude-code-releases/stable";
    const { asked } = lookups({}, { autoUpdatesChannel: "stable" });
    await flushMicrotasks();
    expect(asked).toContain(stable);
    const unknown = lookups({}, { autoUpdatesChannel: "../../elsewhere" });
    await flushMicrotasks();
    expect(unknown.asked).toContain(CLAUDE);
  });

  test("an answer that is no version is ignored and asked for again sooner; the last good one stays", async () => {
    const answers: Record<string, string | undefined> = { [CLAUDE]: "<html>Sign in to the network</html>", [CODEX]: JSON.stringify({ version: 7 }), [AGY]: "{" };
    const { versions, scheduler, asked, changes } = lookups(answers);
    await flushMicrotasks();
    expect(changes()).toBe(0);
    asked.length = 0;
    answers[CLAUDE] = "2.1.356";
    await scheduler.advanceBy(AGENT_VERSION_RETRY_MS);
    expect(asked).toHaveLength(3);
    expect(versions.latest("claude-code")).toBe("2.1.356");
    answers[CLAUDE] = undefined;
    await versions.refresh("claude-code");
    expect(versions.latest("claude-code")).toBe("2.1.356");
    versions.stop();
  });
});

describe("finding a fresh install", () => {
  const env = (path: string) => ({ PATH: path });

  test("looks where installers put programs, after everything the node already has", async () => {
    const posix = new ProgramEnv({ env: env("/usr/bin:/bin"), homeDir: "/home/u", platform: "linux", runner: { exec: async () => MISSING }, agents: ALL });
    expect(posix.current?.PATH).toBe("/usr/bin:/bin:/home/u/.local/bin");
    const windows = new ProgramEnv({
      env: { Path: "C:\\Windows", USERPROFILE: "C:\\Users\\u", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
      homeDir: "C:\\Users\\u",
      platform: "win32",
      runner: { exec: async () => MISSING },
      agents: ALL,
    });
    expect(windows.current?.Path).toBe("C:\\Windows;C:\\Users\\u\\.local\\bin;C:\\Users\\u\\AppData\\Local\\agy\\bin");
    // Without a PATH the system default applies, which a PATH of only these directories would hide.
    expect(new ProgramEnv({ env: { HOME: "/home/u" }, homeDir: "/home/u", platform: "linux", runner: { exec: async () => MISSING }, agents: ALL }).current).toEqual({ HOME: "/home/u" });
  });

  test("asks npm for its global directory once, and again after a setup", async () => {
    let prefix = "Welcome back\n/home/u/.npm-global\n";
    const asked: string[] = [];
    const runner: CommandRunner = {
      exec: async (program, args) => {
        asked.push([program, ...args].join(" "));
        return answer(prefix);
      },
    };
    const programs = new ProgramEnv({ env: env("/usr/bin"), homeDir: "/home/u", platform: "linux", runner, agents: ALL });
    expect(await programs.locate(descriptor("codex"))).toBe(true);
    expect(programs.current?.PATH).toBe("/usr/bin:/home/u/.local/bin:/home/u/.npm-global/bin");
    expect(await programs.locate(descriptor("codex"))).toBe(false);
    expect(asked).toEqual(["/bin/sh -lc npm prefix -g"]);
    programs.forget("codex");
    prefix = "undefined\n";
    expect(await programs.locate(descriptor("codex"))).toBe(false);
    expect(asked).toHaveLength(2);
    expect(await programs.locate(descriptor("agy"))).toBe(false);
    expect(asked).toHaveLength(2);
  });
});

/** What a node leaves for the next one: its files, and the terminals, which go on without it. */
interface Kept {
  readonly dir: string;
  readonly daemon: FakeTerminalDaemon;
}

/** The prober and the setup manager over a fake terminal host, with agents that exist as files on a PATH would. */
async function setups(kept?: Kept) {
  const platform = "linux";
  const dir = kept?.dir ?? mkdtempSync(join(tmpdir(), "cove-agent-setup-"));
  if (kept === undefined) dirs.push(dir);
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  /** Program → directory it is installed in and its version. */
  const installed = new Map<string, { dir: string; version: string }>([["claude", { dir: "/usr/bin", version: "2.1.355" }]]);
  const newest = new Map([["https://downloads.claude.ai/claude-code-releases/latest", "2.1.356"]]);
  let gate: Promise<void> | undefined;
  const runner: CommandRunner = {
    async exec(program, args, options) {
      if (args.at(-1) === "npm prefix -g") return answer("/home/u/.npm-global\n");
      const found = installed.get(program);
      if (found === undefined || !options?.env?.PATH?.split(":").includes(found.dir)) return MISSING;
      const version = found.version;
      if (args[0] === "--version") {
        await gate;
        return answer(version);
      }
      return answer("Logged in");
    },
  };
  const programs = new ProgramEnv({ env: { PATH: "/usr/bin" }, homeDir: "/home/u", platform, runner, agents: ALL });
  const versions = new AgentVersions({ agents: ALL, fetchText: async (url) => newest.get(url), readConfig: async () => undefined, clock, scheduler, platform, arch: "arm64" });
  const reports: DeviceAgent[][] = [];
  const daemon = kept?.daemon ?? new FakeTerminalDaemon();
  const host = new FakeTerminalHost(daemon);
  const closing = new Set<string>();
  const sessions = new Set<string>();
  const bridge = {
    openSession: async ({ id }: { id: string }) => {
      sessions.add(id);
    },
    engine: { session: (id: string) => ({ ...(closing.has(id) && { close: { at: "now" } }) }), lastScreen: () => undefined },
    onTerminalOutput: async () => undefined,
    onScreen: async () => undefined,
    onTerminalResized: async () => undefined,
    closeSession: async () => undefined,
    forgetSession: async (id: string) => {
      sessions.delete(id);
    },
  };
  let next = 0;
  const hints: LoginHint[] = [];
  const terminals: SessionTerminals = await SessionTerminals.open({
    records: new TerminalRecords(join(dir, "terminals.json")),
    host,
    scheduler,
    callbacks: {
      onOutput: (session, bytes, cols) => manager.onOutput(session, bytes, cols),
      onExited: (session, info) => manager.onSessionExited(session, info),
    },
  });
  const prober: AgentProber = new AgentProber({
    runner,
    clock,
    scheduler,
    platform,
    programs,
    versions,
    onChanged: (agents) => reports.push(agents),
    getSetups: (agent) => manager.setupsOf(agent),
    isUpdating: (agent) => manager.isUpdating(agent),
  });
  const manager: AgentSetupManager = new AgentSetupManager({
    terminals,
    prober,
    programs,
    platform,
    getBridge: () => bridge as never,
    generateId: () => `s-${++next}`,
    homeDir: dir,
    onLoginHint: (hint) => hints.push(hint),
  });
  await prober.probeNow();
  for (const terminal of await terminals.reattachAll()) await manager.reattach(terminal);
  prober.start(false);
  await flushMicrotasks();
  const settle = async () => {
    await terminals.idle();
    await flushMicrotasks(40);
  };
  /** Starts one that is over before anyone could look at its terminal. */
  const startEnding = async (kind: string, agent: string) => {
    const out = await manager.start({ kind, agent });
    if (!out.ok) throw new Error(JSON.stringify(out.error));
    await settle();
    return { session: `s-${next}` };
  };
  const start = async (kind: string, agent: string) => {
    const out = await manager.start({ kind, agent });
    if (!out.ok) throw new Error(JSON.stringify(out.error));
    const [address, terminal] = [...daemon.terminals].at(-1) ?? [];
    if (address === undefined || terminal === undefined) throw new Error("no terminal was started");
    return {
      session: `s-${next}`,
      terminal,
      write: (text: string) => daemon.output(address, utf8Encode(text)),
      exit: async (code: number) => {
        daemon.exit(address, code);
        await settle();
      },
    };
  };
  return {
    start,
    startEnding,
    settle,
    sessions,
    host,
    daemon,
    /** The node goes, and comes back over the same files and terminals. */
    restart: async (meanwhile: () => void) => {
      prober.stop();
      terminals.close();
      host.close();
      meanwhile();
      return setups({ dir, daemon });
    },
    installed,
    newest,
    programs,
    prober,
    reports,
    hints,
    versions,
    stop: (session: string) => closing.add(session),
    hold: () => {
      const held = Promise.withResolvers<void>();
      gate = held.promise;
      return () => {
        gate = undefined;
        held.resolve();
      };
    },
    agent: (id: string) => reports.at(-1)?.find((agent) => agent.agent === id),
    dispose: () => {
      prober.stop();
      terminals.close();
    },
  };
}

describe("setups on the node", () => {
  test("offers an update only for an installed version older than the newest", async () => {
    const h = await setups();
    expect(h.agent("claude-code")).toMatchObject({ version: "2.1.355", latest_version: "2.1.356" });
    expect(h.agent("codex")?.latest_version).toBeUndefined();
    for (const version of ["2.1.356", "2.1.1000", "2.2.0"]) {
      h.installed.set("claude", { dir: "/usr/bin", version });
      await h.prober.probeNow();
      expect(h.agent("claude-code")).toMatchObject({ version });
      expect(h.agent("claude-code")?.latest_version).toBeUndefined();
    }
    h.dispose();
  });

  test("an update runs the agent's own command, and its row goes straight from running to the new version", async () => {
    const h = await setups();
    const update = await h.start("update", "claude-code");
    expect(update.terminal.command).toEqual(["claude", "update"]);
    expect(h.agent("claude-code")?.setup).toEqual({ kind: "update", session: update.session });
    const before = h.reports.length;
    h.installed.set("claude", { dir: "/usr/bin", version: "2.1.356" });
    await update.exit(0);
    expect(h.reports).toHaveLength(before + 1);
    expect(h.agent("claude-code")).toMatchObject({ version: "2.1.356", login: { state: "ok" } });
    expect(h.agent("claude-code")).not.toHaveProperty("setup");
    expect(h.agent("claude-code")).not.toHaveProperty("latest_version");
    h.dispose();
  });

  test("finds Codex in npm's own directory after an install, without a restart", async () => {
    const h = await setups();
    const install = await h.start("install", "codex");
    h.installed.set("codex", { dir: "/home/u/.npm-global/bin", version: "0.179.0" });
    await install.exit(0);
    expect(h.agent("codex")).toMatchObject({ installed: true, version: "0.179.0" });
    expect(h.programs.current?.PATH).toContain("/home/u/.npm-global/bin");
    h.dispose();
  });

  test("a setup that ends while a probe is running is probed again", async () => {
    const h = await setups();
    const update = await h.start("update", "claude-code");
    // This probe has read the old version by the time the update is done.
    const release = h.hold();
    const running = h.prober.probeNow();
    await flushMicrotasks();
    h.installed.set("claude", { dir: "/usr/bin", version: "2.1.356" });
    const ended = update.exit(0);
    await flushMicrotasks();
    release();
    await running;
    expect(h.agent("claude-code")).toMatchObject({ version: "2.1.355", setup: { session: update.session } });
    await ended;
    expect(h.agent("claude-code")).toMatchObject({ version: "2.1.356" });
    expect(h.agent("claude-code")).not.toHaveProperty("setup");
    h.dispose();
  });

  test("a failed install reports the end of its output until the next setup", async () => {
    const h = await setups();
    const install = await h.start("install", "agy");
    install.write("\u001b[32m⠋\u001b[0m Downloading 10%\r\u001b[KDownloading 99%\r\n");
    install.write(`Fatal: ${"long ".repeat(40)}line\r\n`);
    await install.exit(1);
    expect(h.agent("agy")).toMatchObject({ installed: false, failed_setup: { kind: "install", session: install.session } });
    expect(h.agent("agy")?.failed_setup?.output).toBe(`Downloading 99%\nFatal: ${"long ".repeat(40)}line`);
    // Another agent's setup and another probe leave it alone.
    await (await h.start("update", "claude-code")).exit(0);
    expect(h.agent("agy")?.failed_setup?.session).toBe(install.session);
    const retry = await h.start("install", "agy");
    expect(h.agent("agy")).not.toHaveProperty("failed_setup");
    h.installed.set("agy", { dir: "/home/u/.local/bin", version: "1.6.2" });
    await retry.exit(0);
    expect(h.agent("agy")).toMatchObject({ installed: true, version: "1.6.2" });
    expect(h.agent("agy")).not.toHaveProperty("failed_setup");
    h.dispose();
  });

  test("keeps only the end of a long output, and drops a failure once the agent has another version", async () => {
    const h = await setups();
    const update = await h.start("update", "claude-code");
    for (let i = 0; i < 200; i++) update.write(`line ${i} ${"x".repeat(150)}\r\n`);
    await update.exit(1);
    const output = h.agent("claude-code")?.failed_setup?.output ?? "";
    expect(output.length).toBeLessThanOrEqual(AGENT_SETUP_TAIL_CHARS);
    expect(output.startsWith("line ")).toBe(true);
    expect(output).toEndWith(`line 199 ${"x".repeat(150)}`);
    h.installed.set("claude", { dir: "/usr/bin", version: "2.1.356" });
    await h.prober.probeNow();
    expect(h.agent("claude-code")).not.toHaveProperty("failed_setup");
    // For good, also when the old version comes back.
    h.installed.set("claude", { dir: "/usr/bin", version: "2.1.355" });
    await h.prober.probeNow();
    expect(h.agent("claude-code")).not.toHaveProperty("failed_setup");
    h.dispose();
  });

  test("an install that ends well but leaves no agent failed; a stopped one did not", async () => {
    const h = await setups();
    const silent = await h.start("install", "agy");
    silent.write("done\r\n");
    await silent.exit(0);
    expect(h.agent("agy")?.failed_setup).toEqual({ kind: "install", session: silent.session, output: "done" });
    const stopped = await h.start("install", "agy");
    h.stop(stopped.session);
    await stopped.exit(143);
    expect(h.agent("agy")).not.toHaveProperty("setup");
    expect(h.agent("agy")).not.toHaveProperty("failed_setup");
    h.dispose();
  });

  describe("a program that prints and ends before the node is attached", () => {
    const LAST = "npm was not found on this device. Install Node.js, then try again.";
    const over = (h: Awaited<ReturnType<typeof setups>>, code: number, quiet: boolean) => {
      const attach = h.host.attach.bind(h.host);
      h.host.attach = async (terminal, ...rest) => {
        h.daemon.output(terminal, utf8Encode(`${LAST}\r\n`));
        if (quiet) Object.assign(h.daemon.terminal(terminal), { state: "finished", exitCode: code, reason: "exited" });
        else h.daemon.exit(terminal, code);
        return attach(terminal, ...rest);
      };
      // A host that takes its time: whatever else would handle this end has done so before `start` goes on.
      const remove = h.host.removeFinished.bind(h.host);
      h.host.removeFinished = async (terminal) => {
        h.host.removeFinished = remove;
        await h.settle();
        await remove(terminal);
      };
    };

    // The host tells of the end on another connection than the attach: either can be first.
    test.each([
      ["the host's event first", false],
      ["the refused attach first", true],
    ])("still reports what it said: %s", async (_name, quiet) => {
      const h = await setups();
      over(h, 127, quiet);
      const install = await h.startEnding("install", "codex");
      expect(h.agent("codex")?.failed_setup).toEqual({ kind: "install", session: install.session, output: LAST });
      expect(h.agent("codex")).toMatchObject({ finished_setup: { session: install.session } });
      expect(h.agent("codex")).not.toHaveProperty("setup");
      expect([h.daemon.terminals.size, h.sessions.size]).toEqual([0, 0]);
      h.dispose();
    });

    test("one the host already knows is over", async () => {
      const h = await setups();
      const start = h.host.start.bind(h.host);
      h.host.start = async (command) => {
        const { terminal } = await start(command);
        h.daemon.output(terminal, utf8Encode(`${LAST}\r\n`));
        h.daemon.exit(terminal, 127);
        return h.daemon.terminal(terminal).record();
      };
      await h.startEnding("install", "codex");
      expect(h.agent("codex")?.failed_setup).toMatchObject({ kind: "install", output: LAST });
      h.dispose();
    });

    test("an update that ends well at once is no failure", async () => {
      const h = await setups();
      over(h, 0, true);
      const update = await h.startEnding("update", "claude-code");
      expect(h.agent("claude-code")).toMatchObject({ finished_setup: { session: update.session } });
      expect(h.agent("claude-code")).not.toHaveProperty("failed_setup");
      h.dispose();
    });
  });

  test("a setup that ended while the node was away, or cut off from its host, reports its last output", async () => {
    const h = await setups();
    const install = await h.start("install", "agy");
    install.write("Downloading\r\n");
    const back = await h.restart(() => {
      install.write("Fatal: no space left on device\r\n");
      h.daemon.exit(install.terminal.address, 1);
    });
    expect(back.agent("agy")).toMatchObject({
      failed_setup: { kind: "install", session: install.session, output: "Downloading\nFatal: no space left on device" },
      finished_setup: { session: install.session },
    });
    expect(back.daemon.terminals.size).toBe(0);

    const update = await back.start("update", "claude-code");
    update.write("Checking\r\n");
    back.daemon.dropStreams();
    update.write("Fatal: permission denied\r\n");
    await update.exit(1);
    expect(back.agent("claude-code")?.failed_setup?.output).toBe("Checking\nFatal: permission denied");
    back.dispose();
  });

  test("a setup still running when the node comes back is reported running, and not as finished", async () => {
    const h = await setups();
    const install = await h.start("install", "agy");
    const back = await h.restart(() => undefined);
    expect(back.agent("agy")?.setup).toEqual({ kind: "install", session: install.session });
    expect(back.agent("agy")).not.toHaveProperty("finished_setup");
    back.dispose();
  });

  test("names the last setup that ended, whatever its kind and result, until the next one ends", async () => {
    const h = await setups();
    const finished = () => h.agent("claude-code")?.finished_setup;
    expect(finished()).toBeUndefined();
    const login = await h.start("login", "claude-code");
    login.write("visit https://claude.ai/oauth/authorize?code=secret\r\n");
    await login.exit(1);
    expect(finished()).toEqual({ session: login.session });
    const stopped = await h.start("update", "claude-code");
    expect(finished()).toEqual({ session: login.session });
    h.stop(stopped.session);
    await stopped.exit(143);
    expect(finished()).toEqual({ session: stopped.session });
    const update = await h.start("update", "claude-code");
    h.installed.set("claude", { dir: "/usr/bin", version: "2.1.356" });
    await update.exit(0);
    expect(finished()).toEqual({ session: update.session });
    expect(h.agent("codex")).not.toHaveProperty("finished_setup");
    h.dispose();
  });

  test("an update nobody saw the end of failed, unless it was stopped", async () => {
    const h = await setups();
    const lost = await h.start("update", "claude-code");
    h.daemon.lose(lost.terminal.address);
    await h.settle();
    expect(h.agent("claude-code")?.failed_setup).toMatchObject({ kind: "update", session: lost.session });
    const stopped = await h.start("update", "claude-code");
    h.stop(stopped.session);
    h.daemon.lose(stopped.terminal.address);
    await h.settle();
    expect(h.agent("claude-code")).toMatchObject({ finished_setup: { session: stopped.session } });
    expect(h.agent("claude-code")).not.toHaveProperty("failed_setup");
    h.dispose();
  });

  test("an agent keeps its last report while its own update replaces its files, and is probed once that is done", async () => {
    const h = await setups();
    const before = h.agent("claude-code");
    const update = await h.start("update", "claude-code");
    h.installed.delete("claude");
    await h.prober.probeNow();
    expect(h.agent("claude-code")).toEqual({ ...before!, setup: { kind: "update", session: update.session } });
    expect(h.prober.lifecycleAgents().find((agent) => agent.id === "claude-code")).not.toHaveProperty("unavailable");
    // One that breaks the agent is reported as what it is.
    await update.exit(1);
    expect(h.agent("claude-code")).toMatchObject({ installed: false, failed_setup: { kind: "update" } });
    h.dispose();
  });

  test("a sign-in opens no browser on the node, says when a code is pasted back, and leaves nothing behind", async () => {
    const h = await setups();
    const login = await h.start("login", "claude-code");
    expect(login.terminal.command).toEqual(["claude", "auth", "login"]);
    expect(login.terminal.env.BROWSER).toBe("true");
    expect(h.agent("claude-code")?.setup).toEqual({ kind: "login", session: login.session, pastes_code: true });
    login.write("visit https://claude.ai/oauth/authorize?code=secret\r\n");
    await login.exit(1);
    expect(h.hints).toEqual([{ session: login.session, kind: "url", url: "https://claude.ai/oauth/authorize?code=secret" } as LoginHint]);
    expect(h.agent("claude-code")).not.toHaveProperty("failed_setup");
    expect(JSON.stringify(h.reports)).not.toContain("secret");
    h.dispose();
  });
});

describe("agent catalog", () => {
  test("a failed download fails the install, and Codex without npm says so", () => {
    for (const { installCommand } of ALL) {
      if (installCommand?.args.some((arg) => arg.includes("| bash"))) expect(installCommand.args.join(" ")).toContain("set -o pipefail");
    }
    for (const command of [descriptor("codex").installCommand, descriptor("codex").windowsInstallCommand]) expect(command?.args.at(-1)).toContain("npm was not found on this device");
  });

  test("every agent that can be updated says where its newest version is, and the other way round", () => {
    for (const agent of ALL) expect(agent.updateCommand === undefined).toBe(agent.versionSource === undefined);
  });
});
