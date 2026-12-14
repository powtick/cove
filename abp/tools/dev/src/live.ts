// A live run: the agent in a PTY in the user's terminal, with the dev tool
// as the product around the bridge. It owns the PTY, the hook endpoint, file
// reads and watching, the store, the clock, the tick, the headless screen
// and the client WebSockets.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, type FSWatcher, mkdirSync, openSync, readdirSync, readSync, statSync, watch, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { HOOK_TOKEN_ENV, HOOK_URL_ENV, type HookEndpoint, type LaunchSpec, type TerminalFacet } from "@agent-bridge/adapter";
import { type AgentFs, Bridge, BridgeEngine, BridgeNoticeSchema, type Clients, type SessionSpec, type Terminals } from "@agent-bridge/bridge";
import { uuidV7 } from "@agent-bridge/protocol";

import type { DevAgent } from "./agents.js";
import { ProbeFilter } from "./probe-filter.js";
import { HeadlessScreen } from "./screen.js";
import { type ClientServer, type ClientSink, isLoopback, newToken, startClientServer } from "./server.js";
import type { SqliteStore } from "./store/index.js";
import { closeStore, openStore, STORE_FILE } from "./store/open.js";

/** The terminal the user runs `bun run dev` in, or a stand-in in tests. */
export interface UserTerminal {
  size(): { cols: number; rows: number };
  write(bytes: Uint8Array): void;
  /** Passes input on until the returned function is called. */
  onInput(listener: (bytes: Uint8Array) => void): () => void;
  onResize(listener: () => void): () => void;
  /** Raw mode while the agent runs: keys (Ctrl-C included) go to the agent unchanged. */
  setRaw(raw: boolean): void;
}

/** This process's own terminal. */
export function processTerminal(): UserTerminal {
  return {
    size: () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
    write: (bytes) => {
      process.stdout.write(bytes);
    },
    onInput(listener) {
      const on = (chunk: Buffer) => listener(new Uint8Array(chunk));
      process.stdin.on("data", on);
      process.stdin.resume();
      return () => {
        process.stdin.off("data", on);
        process.stdin.pause();
      };
    },
    onResize(listener) {
      process.on("SIGWINCH", listener);
      return () => process.off("SIGWINCH", listener);
    },
    setRaw(raw) {
      if (process.stdin.isTTY) process.stdin.setRawMode(raw);
    },
  };
}

export interface LiveOptions {
  readonly agent: DevAgent;
  /** Working directory of the agent. */
  readonly cwd: string;
  /** Arguments for the agent, appended after the adapter's own. */
  readonly args: readonly string[];
  readonly host: string;
  readonly port: number;
  /** Where run directories go. */
  readonly runsRoot: string;
  readonly terminal: UserTerminal;
  /** The agent's environment before the local file's variables. Default: this process's. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Variables from the local agent environment file: given to the agent, written nowhere. */
  readonly secretEnv?: Readonly<Record<string, string>>;
  /** Tick interval. Default 250 ms. */
  readonly tickMs?: number;
  /** Called once everything is ready, right before the agent starts (the place to print where things are). */
  readonly announce?: (info: { url: string; runDir: string; session: string; agentVersion?: string }) => void;
}

export interface LiveRun {
  readonly runDir: string;
  readonly server: ClientServer;
  readonly bridge: Bridge;
  readonly store: SqliteStore;
  /** The ABP session of the agent in the PTY. */
  readonly session: string;
  /** Executable and arguments (hook token redacted). */
  readonly command: readonly string[];
  readonly agentVersion?: string;
  /** Resolves with the agent's exit code after it exited and its session was closed. */
  readonly exited: Promise<number | null>;
  /** Stops the agent if it still runs, then the bridge, the servers and the store. */
  stop(): Promise<void>;
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** A new `<root>/<YYYYMMDD-HHMMSS>-<agent>[-n]`. */
function makeRunDir(root: string, agent: string, ms: number): string {
  const base = join(root, `${stamp(ms)}-${agent}`);
  let dir = base;
  for (let n = 2; existsSync(dir); n++) dir = `${base}-${n}`;
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The agent's executable: an override variable, else the adapter's program on PATH, else the agent's fallback. */
export function resolveCommand(agent: DevAgent, spec: LaunchSpec, env: Readonly<Record<string, string | undefined>>): string[] | undefined {
  for (const name of agent.binEnv) {
    const value = env[name];
    if (value) return [value];
  }
  const onPath = Bun.which(spec.program, { PATH: env.PATH ?? "" });
  if (onPath) return [onPath];
  return agent.fallbackCommand?.();
}

/** `<command> --version`, first version-looking token. */
async function detectVersion(command: readonly string[], env: Record<string, string>, cwd: string): Promise<string | undefined> {
  try {
    const proc = Bun.spawn([...command, "--version"], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => proc.kill(), 10_000);
    const text = await new Response(proc.stdout).text();
    clearTimeout(timer);
    await proc.exited;
    return /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(text)?.[1];
  } catch {
    return undefined;
  }
}

/** Starts the agent and everything around it. Returns once the agent is running. */
export async function startLive(options: LiveOptions): Promise<LiveRun> {
  const { agent, terminal } = options;
  const adapter = agent.adapter;
  const facet = adapter.forms.terminal as TerminalFacet | undefined;
  if (!facet?.launch) throw new Error(`${adapter.name} has no terminal form to launch`);

  // ---------------------------------------------------------------- launch
  const startedAtMs = Date.now();
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.env ?? process.env)) if (v !== undefined) baseEnv[k] = v;
  const hookToken = newToken();
  const newId = () => uuidV7(Date.now(), new Uint8Array(randomBytes(10)));
  const session = newId();
  // The endpoint's port is known only once the hook server listens; the
  // server needs the bridge, which is created below. `bridgeRef` closes that loop.
  let bridgeRef: Bridge | undefined;
  const hookServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 4 << 20,
    development: false,
    async fetch(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/hooks" || !bridgeRef) return new Response("not found\n", { status: 404 });
      const headers: Record<string, string> = {};
      req.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const response = await bridgeRef.onHookHttp({ headers, body: new Uint8Array(await req.arrayBuffer()) });
      return new Response(response.body, { status: response.status, headers: response.headers });
    },
  });
  const cleanupEarly = () => void hookServer.stop(true);

  const endpoint: HookEndpoint = { url: `http://127.0.0.1:${hookServer.port}/hooks`, token: hookToken };
  const hooks = facet.sources.hooks;
  // Hooks for this launch only, when the agent takes them on the command line.
  const perLaunch = hooks?.targets({}).some((t) => t.scope === "launch") ?? false;
  let launch = facet.launch({ abp_session: session, mode: "new", cwd: options.cwd, args: [...options.args], ...(perLaunch ? { hooks: endpoint } : {}) });
  let hooksDelivered = perLaunch && launch.ok;
  if (!launch.ok && perLaunch) {
    launch = facet.launch({ abp_session: session, mode: "new", cwd: options.cwd, args: [...options.args] });
    hooksDelivered = false;
  }
  if (!launch.ok) {
    cleanupEarly();
    throw new Error(`${adapter.name}: ${launch.error}`);
  }
  const spec = launch.value;
  const cwd = spec.cwd ?? options.cwd;
  const command = resolveCommand(agent, spec, baseEnv);
  if (!command) {
    cleanupEarly();
    throw new Error(`\`${spec.program}\` is not on PATH; set ${agent.binEnv.join(" or ")} to the executable`);
  }
  const runDir = makeRunDir(options.runsRoot, adapter.id, startedAtMs);
  const ownHome = agent.home?.(runDir);
  if (ownHome !== undefined) {
    mkdirSync(ownHome, { recursive: true });
    baseEnv.HOME = ownHome;
  }
  // Forwarding hook commands find the endpoint in these variables; ABP_SESSION_ID names the session.
  const agentEnv: Record<string, string> = { ...baseEnv, ...spec.env, [HOOK_URL_ENV]: endpoint.url, [HOOK_TOKEN_ENV]: endpoint.token, ABP_SESSION_ID: session, ...(options.secretEnv ?? {}) };
  // The bridge finds session records under the home the agent actually runs with.
  const home = agentEnv.HOME ?? homedir();
  let hookNote = hooksDelivered ? "launch" : "none";
  if (!hooksDelivered && agent.installHooks) {
    const installed = agent.installHooks({ endpoint, env: agentEnv, home });
    hooksDelivered = installed.installed;
    hookNote = installed.note;
  }
  const agentVersion = await detectVersion(command, agentEnv, cwd);
  const shownArgs = spec.args.map((arg) => arg.replaceAll(hookToken, "<hook-token>"));

  // ---------------------------------------------------------------- bridge
  const store = openStore(join(runDir, STORE_FILE));
  const notices = openSync(join(runDir, "notices.jsonl"), "a");
  const engine = new BridgeEngine({
    server: { name: "abp-dev", version: "0.0.0" },
    // A host of its own per run (named by its session), so that `bun run dev aggregate` can put several runs behind one aggregator.
    host: { id: `dev-${session}`, name: `${adapter.name} in ${basename(cwd)}` },
    hook_token: hookToken,
    hook_url: endpoint.url,
    home,
    external_sessions: "observe",
    transcript_poll_ms: 1000,
    adapters: [adapter],
    ids: { session: newId },
  });

  let pty: import("bun").Terminal | undefined;
  let alive = true;
  let { cols, rows } = terminal.size();

  const sinks = new Map<string, ClientSink>();
  const clients: Clients = {
    send: (conn, bytes) => sinks.get(conn)?.send(bytes),
    close: (conn, reason) => sinks.get(conn)?.close(reason),
  };
  const terminals: Terminals = {
    // OSC 7501 probe replies, step machine keys and clients' terminal input.
    write(id, bytes) {
      if (id === session && alive) pty?.write(bytes);
    },
    // A client with control resized it; a local keystroke gives the size back to this window.
    resize(id, c, r) {
      if (id !== session || !alive) return;
      pty?.resize(c, r);
      screen.resize(c, r);
      void bridge.onTerminalResized(session, c, r);
    },
  };
  const watchers = new Map<string, FSWatcher>();
  const watchFile = (path: string) => {
    if (watchers.has(path)) return;
    try {
      const name = basename(path);
      watchers.set(
        path,
        watch(dirname(path), (_event, file) => {
          if (file === null || file === name) void bridge.fileChanged(path);
        }),
      );
    } catch {
      // No directory yet: the bridge polls on tick.
    }
  };
  const fs: AgentFs = {
    async read(path, offset, length) {
      watchFile(path);
      let fd: number;
      try {
        fd = openSync(path, "r");
      } catch {
        return undefined;
      }
      try {
        const buffer = new Uint8Array(length);
        return buffer.subarray(0, readSync(fd, buffer, 0, length, offset));
      } finally {
        closeSync(fd);
      }
    },
    async stat(path) {
      watchFile(path);
      try {
        const st = statSync(path);
        return { size: st.size, file_id: `${st.dev}:${st.ino}` };
      } catch {
        return undefined;
      }
    },
    async list(path) {
      try {
        return readdirSync(path);
      } catch {
        return undefined;
      }
    },
    write() {
      return Promise.reject(new Error("the dev tool never writes agent files"));
    },
  };
  const bridge = new Bridge(engine, { store, fs, terminals, clients, clock: { now: Date.now } });
  bridgeRef = bridge;
  bridge.onEvent((notice) => {
    if (notice.kind !== "event") writeSync(notices, `${JSON.stringify({ at: new Date().toISOString(), ...BridgeNoticeSchema.encode(notice) })}\n`);
  });

  let server: ClientServer;
  try {
    server = startClientServer({
      host: options.host,
      port: options.port,
      ...(isLoopback(options.host) ? {} : { token: newToken() }),
      endpoint: {
        open(conn, sink) {
          sinks.set(conn, sink);
          void bridge.onClientConnected(conn);
        },
        message: (conn, bytes) => void bridge.onClientBytes(conn, bytes),
        close(conn) {
          sinks.delete(conn);
          void bridge.onClientClosed(conn);
        },
      },
    });
  } catch (error) {
    cleanupEarly();
    closeStore(store);
    closeSync(notices);
    throw error;
  }

  writeFileSync(
    join(runDir, "meta.json"),
    `${JSON.stringify(
      {
        agent: adapter.id,
        ...(agentVersion ? { agent_version: agentVersion } : {}),
        source: "terminal",
        session,
        program: command.join(" "),
        args: shownArgs,
        cwd,
        hooks: hookNote,
        started_at: new Date(startedAtMs).toISOString(),
      },
      null,
      2,
    )}\n`,
  );

  const sessionSpec: SessionSpec = {
    id: session,
    agent: adapter.id,
    source: "terminal",
    ...(agentVersion ? { agent_version: agentVersion } : {}),
    title: adapter.name,
    created_at: new Date(startedAtMs).toISOString(),
    terminal: { writable: true, cols, rows, screen: true, local_view: true },
    run: `pty-${process.pid}`,
    installed_hooks: hooksDelivered ? (hooks?.required.map((h) => h.event) ?? []) : [],
    ...(agentEnv.CODEX_HOME ? { facts: { codex_home: agentEnv.CODEX_HOME } } : {}),
  };
  await bridge.openSession(sessionSpec);

  // ---------------------------------------------------------------- screen
  const screen = new HeadlessScreen({
    cols,
    rows,
    onSnapshot(snapshot) {
      if (alive) void bridge.onScreen(session, snapshot);
    },
  });

  // ---------------------------------------------------------------- the agent
  // When the bridge answers OSC 7501 probes, the user's terminal must not see them too.
  const probeFilter = facet.sources.osc?.answerProbe ? new ProbeFilter() : undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const toUser = (bytes: Uint8Array) => {
    if (!probeFilter) return terminal.write(bytes);
    if (flushTimer !== undefined) clearTimeout(flushTimer);
    flushTimer = undefined;
    const out = probeFilter.push(bytes);
    if (out.length > 0) terminal.write(out);
    if (probeFilter.holding) {
      flushTimer = setTimeout(() => {
        const held = probeFilter.flush();
        if (held.length > 0) terminal.write(held);
      }, 30);
    }
  };

  options.announce?.({ url: server.url, runDir, session, ...(agentVersion ? { agentVersion } : {}) });
  let proc: import("bun").Subprocess;
  try {
    proc = Bun.spawn(command.concat(spec.args), {
      cwd,
      env: agentEnv,
      terminal: {
        cols,
        rows,
        ...(agentEnv.TERM === undefined ? {} : { name: agentEnv.TERM }),
        data(_term, data) {
          const bytes = data.slice();
          toUser(bytes);
          screen.feed(bytes);
          void bridge.onTerminalOutput(session, bytes);
        },
      },
    });
  } catch (error) {
    alive = false;
    screen.close();
    await bridge.closeSession(session, "agent failed to start");
    await bridge.idle();
    await server.stop();
    cleanupEarly();
    closeStore(store);
    closeSync(notices);
    throw error;
  }
  pty = proc.terminal!;

  terminal.setRaw(true);
  const stopInput = terminal.onInput((bytes) => {
    if (!alive) return;
    pty?.write(bytes);
    // Local keys hold the terminal for a moment: remote input waits, step machines too.
    void bridge.onLocalInput(session);
  });
  const stopResize = terminal.onResize(() => {
    const next = terminal.size();
    if (next.cols === cols && next.rows === rows) return;
    cols = next.cols;
    rows = next.rows;
    // This window's size; it is the terminal's size while the local side has control.
    void bridge.onTerminalViewResized(session, cols, rows);
  });
  const tick = setInterval(() => void bridge.tick(), options.tickMs ?? 250);

  const exited = proc.exited.then(async (code) => {
    alive = false;
    // A hook arriving now is stale; it would only reopen a session as an observed one.
    bridgeRef = undefined;
    stopInput();
    stopResize();
    terminal.setRaw(false);
    if (flushTimer !== undefined) clearTimeout(flushTimer);
    const held = probeFilter?.flush();
    if (held && held.length > 0) terminal.write(held);
    // Everything this run bridged ends with the agent: its own session, and sessions opened by hooks.
    await bridge.idle();
    for (const id of bridge.engine.sessions()) await bridge.closeSession(id, `agent exited with ${code}`);
    await bridge.idle();
    return code;
  });

  let stopping: Promise<void> | undefined;
  return {
    runDir,
    server,
    bridge,
    store,
    session,
    command: [...command, ...shownArgs],
    ...(agentVersion ? { agentVersion } : {}),
    exited,
    stop() {
      stopping ??= (async () => {
        if (alive) {
          proc.kill("SIGTERM");
          const timer = setTimeout(() => proc.kill("SIGKILL"), 2000);
          await exited.catch(() => undefined);
          clearTimeout(timer);
        } else {
          await exited.catch(() => undefined);
        }
        clearInterval(tick);
        for (const w of watchers.values()) w.close();
        await bridge.idle();
        await server.stop();
        await hookServer.stop(true);
        screen.close();
        pty?.close();
        closeStore(store);
        closeSync(notices);
      })();
      return stopping;
    },
  };
}
