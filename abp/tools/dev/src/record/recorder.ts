// One recording: the product around a bridge, with nobody at the terminal.
//
// The recorder owns the agents' processes (process.ts: a PTY inside a
// sandbox and a headless emulator that answers terminal queries), the hook
// endpoint, file reads and watching, the clock and the tick; scripted
// clients (client.ts) and waits (waiter.ts) go through it. It hands the
// bridge only scrubbed data (see scrub.ts) and records everything the bridge
// gets (`Bridge.onInput` → bridge.jsonl) and writes to the agent
// (`Bridge.onOutput` → expected.writes.jsonl). Scenario scripts drive it:
// they type as the local user, answer dialogs, and wait for conditions on
// the screen, OSC 7501, hooks and record files, never for a fixed time.
import { type FSWatcher, watch } from "node:fs";
import { dirname } from "node:path";

import type { AgentDefinition, LaunchRequest, LaunchSpec } from "@agent-bridge/adapter";
import { Bridge, type BridgeConfig, BridgeEngine, type BridgeInput, type BridgeNotice, BridgeNoticeSchema, type BridgeOutput, type SessionSpec, type TerminalSpec } from "@agent-bridge/bridge";
import { MemoryStore, replayEngineOptions } from "@agent-bridge/conformance";
import { base64Encode, type JsonValue, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { encodeKeys, legacyEncoder, keys as parseKeys, type ScreenSnapshot } from "@agent-bridge/term";

import { RecClient } from "./client.js";
import { type LineTransform, ScrubbedFiles } from "./files.js";
import { AgentProcess, type ProcessSpec } from "./process.js";
import type { Scrubber } from "./scrub.js";
import { Waiter } from "./waiter.js";

/** The hook endpoint as recordings show it (the real one listens on a random port). */
export const HOOK_URL = "http://127.0.0.1:47600/hooks";
/** The hook token of every recording (`meta.json` default for replays). */
export const HOOK_TOKEN = "fixture-token";
/** Where the bridge's home points: every recorded path is under it or under the workspace placeholder. */
export const HOME = "/path/to/user";

/** A recorded action of the local user (for `inputs.json`). */
export interface TypedAction {
  readonly at_ms: number;
  readonly session: string;
  readonly action: "keys" | "paste" | "type" | "raw";
  readonly text?: string;
  readonly keys?: readonly string[];
  /** Scrubbed bytes, base64. */
  readonly bytes: string;
  readonly note?: string;
}

/** A hook request as the agent sent it (unscrubbed), for waits. */
export interface SeenHook {
  readonly at: number;
  readonly session?: string;
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

export interface RecorderOptions {
  readonly adapter: AgentDefinition;
  readonly scrubber: Scrubber;
  readonly transform?: LineTransform;
  /** Bridge settings beyond the replay defaults; written to `meta.json`. */
  readonly config?: Partial<BridgeConfig>;
  /** Called with every line of the recorder's own log. */
  readonly log?: (line: string) => void;
  /** Starts an agent for a `launch` output of the bridge (session/create, resume, fork). */
  readonly launch?: (session: string, request: LaunchRequest, spec: LaunchSpec) => Promise<{ process: ProcessSpec; terminal: TerminalSpec } | { error: string }>;
  /** How long terminal output is collected before it goes to the bridge. Default 200 ms. */
  readonly outputWindowMs?: number;
  /** A screen is fed once it has been still this long. Default 300 ms. */
  readonly screenQuietMs?: number;
  /** A screen that keeps changing is fed this often. Default 5000 ms. */
  readonly screenMaxWaitMs?: number;
  /** Interval of the bridge's tick. Default 1000 ms. */
  readonly tickMs?: number;
  /** Puts an attachment a client uploaded (`ref`) where the agent can read it; returns the path as the bridge sees it (scrubbed), or nothing. */
  readonly stage?: (session: string, ref: string) => string | undefined;
}

/** How often the product looks at the files the bridge follows, and re-checks waits. */
const POLL_MS = 250;
/** File change notices for one path closer together than this become one. */
const CHANGE_MS = 100;

/** The product around one bridge. */
export class Recorder {
  readonly scrubber: Scrubber;
  readonly files: ScrubbedFiles;
  readonly store = new MemoryStore();
  readonly inputs: BridgeInput[] = [];
  readonly outputs: BridgeOutput[] = [];
  readonly notices: BridgeNotice[] = [];
  readonly hooks: SeenHook[] = [];
  readonly typed: TypedAction[] = [];
  readonly processes = new Map<string, AgentProcess>();
  /** Sessions whose process ended and was reported. */
  readonly closed = new Set<string>();
  readonly clients = new Map<string, RecClient>();
  readonly config: Partial<BridgeConfig>;
  readonly startedAt = Date.now();
  readonly outputWindowMs: number;
  readonly screenQuietMs: number;
  readonly screenMaxWaitMs: number;
  bridge!: Bridge;
  engine!: BridgeEngine;
  hookUrl = "";
  readonly #options: RecorderOptions;
  readonly #waiter = new Waiter();
  readonly #watchers = new Map<string, FSWatcher>();
  /** Scrubbed path → last real size seen by the product's own polling. */
  readonly #followed = new Map<string, number>();
  readonly #changes = new Map<string, ReturnType<typeof setTimeout>>();
  #hookServer: import("bun").Server<undefined> | undefined;
  #tick: ReturnType<typeof setInterval> | undefined;
  #lastTick = 0;
  #clientCounter = 0;

  constructor(options: RecorderOptions) {
    this.#options = options;
    this.scrubber = options.scrubber;
    this.files = new ScrubbedFiles(options.scrubber, options.transform);
    this.config = options.config ?? {};
    this.outputWindowMs = options.outputWindowMs ?? 200;
    this.screenQuietMs = options.screenQuietMs ?? 300;
    this.screenMaxWaitMs = options.screenMaxWaitMs ?? 5000;
  }

  log(line: string): void {
    this.#options.log?.(`[${((Date.now() - this.startedAt) / 1000).toFixed(2)}] ${line}`);
  }

  poke(): void {
    this.#waiter.poke();
  }

  /** Waits until `check` holds. On timeout the error shows the main screen. */
  until(what: string, check: () => boolean, timeoutMs = 120_000): Promise<void> {
    return this.#waiter.until(what, check, timeoutMs, () => this.describe());
  }

  /** What the processes show now, for errors and logs. */
  describe(): string {
    return [...this.processes.values()]
      .map(
        (p) =>
          `--- ${p.session} (osc ${
            p.oscSeen
              .slice(-8)
              .map((o) => o.state)
              .join(",") || "-"
          }, ${p.alive ? "running" : `exited ${p.exitCode}`}) ---\n${p.emulator.text().replace(/\n+$/, "")}`,
      )
      .join("\n");
  }

  /** Starts the hook endpoint and the bridge. */
  async start(): Promise<void> {
    this.#hookServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      maxRequestBodySize: 8 << 20,
      development: false,
      fetch: (req) => this.#hook(req),
    });
    this.hookUrl = `http://127.0.0.1:${this.#hookServer.port}/hooks`;
    this.#makeBridge();
    const tickMs = this.#options.tickMs ?? 1000;
    this.#tick = setInterval(() => {
      if (Date.now() - this.#lastTick >= tickMs) {
        this.#lastTick = Date.now();
        void this.bridge.tick();
      }
      this.#poll();
      this.poke();
    }, POLL_MS);
  }

  /** Everything the processes printed so far goes to the bridge (before the product hands it anything else). */
  flushOutput(): void {
    for (const p of this.processes.values()) void p.flushOutput();
  }

  /** Bytes from a scripted client, after the output so far. */
  clientBytes(conn: string, bytes: Uint8Array): Promise<void> {
    this.flushOutput();
    return this.bridge.onClientBytes(conn, bytes);
  }

  /** A followed file changed: notices close together become one. */
  #changed(path: string): void {
    if (this.#changes.has(path)) return;
    this.#changes.set(
      path,
      setTimeout(() => {
        this.#changes.delete(path);
        void this.bridge.fileChanged(path);
      }, CHANGE_MS),
    );
  }

  #makeBridge(): void {
    const engineOptions = replayEngineOptions(this.#options.adapter, { home: HOME, hook_token: HOOK_TOKEN, config: this.config });
    this.engine = new BridgeEngine(engineOptions);
    this.bridge = new Bridge(this.engine, {
      store: this.store,
      fs: this.#fs(),
      terminals: {
        write: (session, bytes) => this.processes.get(session)?.fromBridge(bytes),
        resize: (session, cols, rows) => this.processes.get(session)?.resize(cols, rows),
      },
      clients: {
        send: (conn, bytes) => this.clients.get(conn)?.receive(bytes),
        close: (conn) => void this.clients.delete(conn),
      },
      launcher: {
        launch: async (session, request, spec) => {
          const launch = this.#options.launch;
          if (!launch) return { ok: false, reason: "this recording does not launch agents" };
          const started = await launch(session, request, spec);
          if ("error" in started) return { ok: false, reason: started.error };
          this.spawn(session, started.process, started.terminal);
          return { ok: true, run: `pty-${this.processes.size}`, terminal: started.terminal };
        },
        stop: (session) => this.processes.get(session)?.kill(),
      },
      attachments: {
        stage: async (session, ref) => this.#options.stage?.(session, ref),
      },
      clock: { now: Date.now },
    });
    this.bridge.onInput((input) => this.inputs.push(input));
    this.bridge.onOutput((output) => this.outputs.push(output));
    this.bridge.onEvent((notice) => {
      this.notices.push(notice);
      if (notice.kind !== "event") this.log(`notice ${JSON.stringify(BridgeNoticeSchema.encode(notice)).slice(0, 300)}`);
      this.poke();
    });
  }

  /** The hook endpoint, as a product: every request goes to the bridge, scrubbed. */
  async #hook(req: Request): Promise<Response> {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/hooks") return new Response("not found\n", { status: 404 });
    const headers: Record<string, string> = {};
    req.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const body = new Uint8Array(await req.arrayBuffer());
    try {
      const payload = JSON.parse(utf8Decode(body)) as Record<string, unknown>;
      const event = this.#options.adapter.forms.terminal?.sources.hooks?.identify(payload as JsonValue)?.event ?? "?";
      this.hooks.push({ at: Date.now(), event, payload, ...(headers["x-abp-session"] ? { session: headers["x-abp-session"] } : {}) });
      this.log(`hook ${event}${headers["x-abp-session"] ? "" : " (no session header)"}`);
    } catch {
      this.log("hook with a body that is not JSON");
    }
    // Only what the bridge needs: the ABP headers and the content type, scrubbed.
    const forwarded: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) if (name.startsWith("x-abp-") || name === "content-type") forwarded[name] = this.scrubber.text(value);
    this.flushOutput();
    const response = await this.bridge.onHookHttp({ headers: forwarded, body: this.scrubber.bytes(body) });
    this.poke();
    return new Response(this.scrubber.unscrubBytes(response.body), { status: response.status, headers: response.headers });
  }

  #fs() {
    const inner = this.files.fs();
    const follow = (path: string) => {
      const real = this.files.real(path);
      if (!this.#followed.has(path)) this.#followed.set(path, ScrubbedFiles.size(real));
      this.#watch(path, real);
    };
    return {
      read: async (path: string, offset: number, length: number) => {
        follow(path);
        return inner.read(path, offset, length);
      },
      stat: async (path: string) => {
        follow(path);
        return inner.stat!(path);
      },
      list: inner.list!,
      write: inner.write,
    };
  }

  #watch(path: string, real: string): void {
    const dir = dirname(real);
    if (this.#watchers.has(`${dir}\0${path}`)) return;
    try {
      const name = real.slice(dir.length + 1);
      this.#watchers.set(
        `${dir}\0${path}`,
        watch(dir, (_event, file) => {
          if (file === null || file === name) this.#changed(path);
        }),
      );
    } catch {
      // No directory yet: the product's polling covers it.
    }
  }

  /** The product's own polling: a followed file that grew is reported changed. */
  #poll(): void {
    for (const [path, size] of this.#followed) {
      const now = ScrubbedFiles.size(this.files.real(path));
      if (now !== size) {
        this.#followed.set(path, now);
        this.#changed(path);
      }
    }
  }

  /** Real sizes of every followed file, to tell when the agent stopped writing. */
  followedSizes(): string {
    return [...this.#followed.keys()].map((p) => `${p}:${ScrubbedFiles.size(this.files.real(p))}`).join(",");
  }

  /** A scrubbed copy of a screen. */
  scrubScreen(screen: ScreenSnapshot): ScreenSnapshot {
    return { ...screen, lines: screen.lines.map((l) => this.scrubber.text(l)), ...(screen.title === undefined ? {} : { title: this.scrubber.text(screen.title) }) };
  }

  /** Starts an agent process for a session (the session is opened separately). */
  spawn(session: string, spec: ProcessSpec, terminal: { cols: number; rows: number }, bridged = true): AgentProcess {
    const quirks = this.#options.adapter.forms.terminal?.terminal;
    const proc = new AgentProcess(this, session, spec, terminal, quirks, bridged);
    this.processes.set(session, proc);
    void proc.exited.then(async (code) => {
      this.log(`process of ${proc.session} exited with ${code}`);
      // The product reports the end of a terminal it owns, after the agent's last writes were read; and the end of an
      // external process it watched, once the bridge has opened the observed session for it (it may adopt it then).
      if (!proc.bridged && !this.engine.sessions().includes(proc.session)) return;
      await this.drainFiles();
      await this.bridge.closeSession(proc.session, `agent exited with ${code}`);
      this.closed.add(proc.session);
      this.poke();
    });
    return proc;
  }

  /** Files a process under another session id (an observed session the bridge opened for it). */
  rekey(from: string, to: string): void {
    const proc = this.processes.get(from);
    if (!proc) return;
    this.processes.delete(from);
    proc.session = to;
    this.processes.set(to, proc);
  }

  /** Input positions before which the product restarted (a new bridge on the same store). */
  readonly restarts: number[] = [];

  /**
   * The product restarts: a new engine and driver on the same store and the
   * same product interfaces; sessions whose terminal outlived the restart
   * are opened again with \`reattach\`.
   */
  async restart(specs: readonly SessionSpec[]): Promise<void> {
    this.flushOutput();
    await this.settle();
    for (const conn of [...this.clients.keys()]) {
      this.clients.delete(conn);
    }
    this.restarts.push(this.inputs.length);
    this.log(`restart at input ${this.inputs.length}`);
    this.#makeBridge();
    for (const spec of specs) await this.bridge.openSession(spec);
    await this.settle();
  }

  /** Opens a session the product started (its terminal is the process's). */
  async open(spec: SessionSpec): Promise<void> {
    this.flushOutput();
    await this.bridge.openSession(spec);
  }

  /** Connects a scripted client. */
  async connect(name?: string): Promise<RecClient> {
    const conn = name ?? `client-${++this.#clientCounter}`;
    const client = new RecClient(this, conn);
    this.clients.set(conn, client);
    await this.bridge.onClientConnected(conn);
    client.engine.tick(Date.now());
    for (const o of client.engine.initialize({ name: conn })) if (o.type === "send") void this.clientBytes(conn, o.bytes);
    await this.until(`${conn} initialized`, () => client.outputs.some((o) => o.type === "response"), 10_000).catch(() => undefined);
    return client;
  }

  /** Types bytes into a session's terminal as the local user. */
  typeBytes(session: string, bytes: Uint8Array, action: Omit<TypedAction, "at_ms" | "session" | "bytes">): void {
    const proc = this.processes.get(session);
    if (!proc) throw new Error(`no process for ${session}`);
    proc.type(bytes);
    this.typed.push({ at_ms: Date.now() - this.startedAt, session, ...action, bytes: base64Encode(this.scrubber.bytes(bytes)) });
    this.log(`${action.action} ${action.keys?.join(" ") ?? JSON.stringify(action.text ?? "").slice(0, 80)}${action.note ? ` (${action.note})` : ""}`);
  }

  /**
   * Logical keys (`enter`, `escape`, `ctrl+c`, `shift+tab`, `down`, `1`),
   * encoded the legacy way: the recorder's emulator does not support the
   * Kitty keyboard protocol (it never answers the query), so it sends what
   * such a terminal sends, whatever flags the program pushed.
   */
  keys(session: string, ...names: string[]): void {
    const proc = this.processes.get(session)!;
    const presses = parseKeys(...names);
    const encoded = encodeKeys(legacyEncoder, presses, proc.modes.modes);
    if (!encoded.ok) throw new Error(`cannot encode ${JSON.stringify(encoded.error)}`);
    this.typeBytes(session, encoded.value, { action: "keys", keys: names });
  }

  /** Pastes text, bracketed when the program asked for bracketed paste. */
  paste(session: string, text: string): void {
    const proc = this.processes.get(session)!;
    const bytes = proc.modes.modes.bracketedPaste ? utf8Encode(`\x1b[200~${text}\x1b[201~`) : utf8Encode(text);
    this.typeBytes(session, bytes, { action: "paste", text });
  }

  /** Types text as it is (no bracketed paste). */
  typeText(session: string, text: string, note?: string): void {
    this.typeBytes(session, utf8Encode(text), { action: "type", text, ...(note ? { note } : {}) });
  }

  /** Waits until the bridge has carried out everything so far. */
  async settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await this.bridge.idle();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
  }

  /** Reads every followed file once more (after the agent exited) and waits for the bridge. */
  async drainFiles(): Promise<void> {
    for (const [path, timer] of this.#changes) {
      clearTimeout(timer);
      this.#changes.delete(path);
    }
    for (const path of this.#followed.keys()) void this.bridge.fileChanged(path);
    await this.settle();
  }

  /** Stops everything: remaining processes, the tick, watchers, servers. */
  async stop(): Promise<void> {
    for (const proc of this.processes.values()) {
      if (proc.alive) {
        proc.kill("SIGTERM");
        const timer = setTimeout(() => proc.kill("SIGKILL"), 3000);
        await proc.exited;
        clearTimeout(timer);
      }
    }
    if (this.#tick !== undefined) clearInterval(this.#tick);
    for (const timer of this.#changes.values()) clearTimeout(timer);
    this.#changes.clear();
    for (const w of this.#watchers.values()) w.close();
    await this.settle();
    for (const proc of this.processes.values()) proc.close();
    await this.#hookServer?.stop(true);
  }
}
