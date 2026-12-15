// A scenario run: one recorder, one agent, one workspace, and the helpers
// scenario scripts use. Writes the fixture and checks it: the bridge replay
// must reproduce it, nothing of the machine it was recorded on may be left in
// it, and no line of the user's global instruction files may appear in what
// was recorded.
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { HOOK_TOKEN_ENV, HOOK_URL_ENV, type HookEndpoint, type LaunchRequest, type LaunchSpec } from "@agent-bridge/adapter";
import { type BridgeConfig, BridgeInputSchema, exportSession, type SessionSpec } from "@agent-bridge/bridge";
import { agentWrites, loadFixture, runBridgeReplay } from "@agent-bridge/conformance";
import type { AgentAction, ConfigOption, InputPart, Interaction } from "@agent-bridge/protocol";
import { uuidV7 } from "@agent-bridge/protocol";

import { nodeFs } from "../../../fixtures/node-fs.js";
import type { RecClient } from "./client.js";
import { baseEnv, globalSignatures, hostZone, newWorkspace, type SandboxPrefix, sandboxPrefix, scrubRules } from "./lab.js";
import { leftovers } from "./leftovers.js";
import type { AgentProcess, ProcessSpec } from "./process.js";
import type { AgentLab, LaunchOptions, RecordProfile, Workspace } from "./profile.js";
import { KIT, option } from "./profiles.js";
import { HOME, HOOK_TOKEN, HOOK_URL, Recorder } from "./recorder.js";
import { Scrubber } from "./scrub.js";

/** The terminal size of every recording: wide enough for the agents' layouts and the lab's paths, small enough to keep screens short. */
const SIZE = { cols: 100, rows: 30 } as const;

/** The terminal a recording opens: writable, with a screen, following the local view. */
const TERMINAL = { writable: true, cols: SIZE.cols, rows: SIZE.rows, screen: true, local_view: true } as const;

/** What a scenario script gets. */
export interface RunOptions {
  readonly agent: RecordProfile;
  /** Every agent the recorder knows: the sandbox hides all their global configuration. */
  readonly profiles: readonly RecordProfile[];
  /** Files with credentials the recorder read, hidden in the sandbox. */
  readonly secretFiles?: readonly string[];
  readonly lab: AgentLab;
  readonly scenario: string;
  readonly description: string;
  readonly version: string;
  /** The version the product tells the bridge, when a scenario pretends another one (default `version`). */
  readonly reportedVersion?: string;
  readonly secretEnv: Readonly<Record<string, string>>;
  readonly launch: LaunchOptions;
  readonly config?: Partial<BridgeConfig>;
  /** Where the recorder's own log and screens go (outside the repository). */
  readonly runDir: string;
}

/** The product's session ids: UUIDv7 from the clock and random bytes, as a product makes them. */
function productSessionId(): string {
  return uuidV7(Date.now(), crypto.getRandomValues(new Uint8Array(10)));
}

export class Run {
  readonly rec: Recorder;
  readonly agent: RecordProfile;
  readonly lab: AgentLab;
  readonly ws: Workspace;
  readonly options: RunOptions;
  readonly notes: string[] = [];
  readonly snaps: { name: string; screen: unknown }[] = [];
  /** The first session: the one the fixture exports. */
  main = "";
  #log: string;
  #sandboxPrefix: SandboxPrefix | undefined;

  constructor(options: RunOptions, ws?: Workspace) {
    this.options = options;
    this.agent = options.agent;
    this.lab = options.lab;
    this.ws = ws ?? newWorkspace(options.lab, options.scenario);
    rmSync(options.runDir, { recursive: true, force: true });
    mkdirSync(options.runDir, { recursive: true });
    this.#log = join(options.runDir, "recorder.log");
    writeFileSync(this.#log, "");
    const scrubber = new Scrubber(scrubRules(this.lab, this.ws, options.secretEnv, options.agent.scrub?.(this.lab, this.ws) ?? []), options.agent.patterns ?? []);
    this.rec = new Recorder({
      adapter: options.agent.adapter,
      scrubber,
      transform: options.agent.transform,
      // The product watches the files the bridge follows and reports changes: the bridge need not poll them.
      config: { transcript_poll_ms: 0, ...options.config },
      log: (line) => appendFileSync(this.#log, `${line}\n`),
      launch: async (session, request, spec) => this.#launchFromBridge(session, request, spec),
      stage: (_session, ref) => this.#stageUpload(ref),
    });
  }

  /** Files a client uploaded, by `ref`: staged into the workspace when the bridge asks. */
  readonly uploads = new Map<string, string>();

  #stageUpload(ref: string): string | undefined {
    const from = this.uploads.get(ref);
    if (!from) return undefined;
    const dir = join(this.ws.cwd, ".uploads");
    mkdirSync(dir, { recursive: true });
    const to = join(dir, `${ref}-${basename(from)}`);
    copyFileSync(from, to);
    this.rec.log(`staged ${ref} at ${to}`);
    return this.rec.scrubber.text(to);
  }

  // ------------------------------------------------------------ the client

  /** Whether a session offers a capability now, as the bridge resolved it (a client's request needs it). */
  offers(card: string, session?: string): boolean {
    return Object.hasOwn(this.rec.engine.session(session ?? this.main)?.capabilities ?? {}, card);
  }

  /** The session's settings as the bridge has them now. */
  config(session?: string): readonly ConfigOption[] {
    return this.rec.engine.session(session ?? this.main)?.config ?? [];
  }

  /** The session's agent actions as the bridge has them now. */
  actions(session?: string): readonly AgentAction[] {
    return this.rec.engine.session(session ?? this.main)?.actions ?? [];
  }

  #phone: RecClient | undefined;

  /** The client that acts through the bridge in a scenario, subscribed to the main session. */
  async phone(): Promise<RecClient> {
    if (!this.#phone) {
      this.#phone = await this.rec.connect("phone");
      await this.#phone.call("session/subscribe", { session: this.main });
    }
    return this.#phone;
  }

  #inputs = 0;

  /** A client's prompt through the bridge (text, or parts), then the turn it starts, like `ask`. Returns how the turn ended. */
  async clientAsk(prompt: string | InputPart[], label = "answered", options: { session?: string; end?: readonly string[] } = {}): Promise<string> {
    const phone = await this.phone();
    const session = options.session ?? this.main;
    const mark = this.oscMark(options.session);
    const hooks = this.hookMark();
    const parts = typeof prompt === "string" ? [{ type: "text", text: prompt }] : prompt;
    const answer = await phone.call("session/prompt", { session, input_id: `in-${++this.#inputs}`, parts });
    if (!answer.ok) throw new Error(`session/prompt: ${JSON.stringify(answer.error).slice(0, 300)}`);
    const end = await this.turnDone(mark, hooks, options.end ?? ["done", "idle"], 240_000, options.session);
    return this.#settleTurn(end, label, options.session);
  }

  /** The quiet after a turn, then a snapshot; returns how the turn ended. */
  async #settleTurn(end: string, label: string, session?: string): Promise<string> {
    await this.quiet(1500, 60_000, session);
    await this.snap(label, session);
    return end;
  }

  /** A client's request through the bridge; throws with the error unless it is answered without one. */
  async client(method: string, params: Record<string, unknown>, timeoutMs = 120_000): Promise<unknown> {
    const phone = await this.phone();
    const answer = await phone.call(method as never, params, timeoutMs);
    this.note(`${method}: ${answer.ok ? "ok" : JSON.stringify(answer.error).slice(0, 200)}`);
    if (!answer.ok) throw new Error(`${method}: ${JSON.stringify(answer.error).slice(0, 300)}`);
    return answer.value;
  }

  /** Waits until the session has an open interaction of `kind` a client can answer, and returns it. */
  async interaction(kind: string, timeoutMs = 180_000, session?: string): Promise<Interaction> {
    let found: Interaction | undefined;
    await this.rec.until(
      `a ${kind} a client can answer`,
      () => {
        found = this.rec.engine.openInteractions(session ?? this.main).find((i) => i.kind === kind && i.state === "pending" && i.answerable.includes("client"));
        return found !== undefined;
      },
      timeoutMs,
    );
    return found!;
  }

  /** The interaction as the bridge has it now (another occurrence, its resolution). */
  current(id: string, session?: string): Interaction | undefined {
    return this.rec.engine.openInteractions(session ?? this.main).find((i) => i.id === id);
  }

  /** The main process. */
  get proc(): AgentProcess {
    const p = this.rec.processes.get(this.main);
    if (!p) throw new Error("no main process");
    return p;
  }

  note(text: string): void {
    this.notes.push(text);
    this.rec.log(`NOTE ${text}`);
  }

  /** The command line for a launch, inside the sandbox, with the recorder's hook endpoint. */
  command(session: string, request: Omit<LaunchRequest, "abp_session" | "cwd">, launch: LaunchOptions = this.options.launch): ProcessSpec {
    const facet = this.agent.adapter.forms.terminal!;
    const perLaunch = facet.sources.hooks?.targets({}).some((t) => t.scope === "launch") ?? false;
    const spec = facet.launch!({
      abp_session: session,
      cwd: this.ws.cwd,
      ...request,
      args: [...this.agent.model(launch).args, ...this.agent.args(this.ws, launch, this.#sandbox()), ...(request.args ?? [])],
      ...(perLaunch ? { hooks: this.endpoint() } : {}),
    });
    if (!spec.ok) throw new Error(spec.error);
    return this.#process(session, spec.value, launch);
  }

  /** The recorder's hook endpoint, as the agent's configuration names it. */
  endpoint(): HookEndpoint {
    return { url: this.rec.hookUrl, token: HOOK_TOKEN };
  }

  /** A separate CLI invocation with the session's sandbox and isolated home. */
  probe(args: string[]): ProcessSpec {
    return this.#process(this.main, { program: this.agent.program(), args, env: {} }, this.options.launch);
  }

  /** The sandbox every agent process runs under (built once: its inputs do not change during a run). */
  #sandbox(): SandboxPrefix {
    this.#sandboxPrefix ??= sandboxPrefix(this.lab.lab, this.options.profiles, this.options.secretFiles, this.agent.short);
    return this.#sandboxPrefix;
  }

  #process(session: string, spec: LaunchSpec, launch: LaunchOptions): ProcessSpec {
    const endpoint = this.endpoint();
    const sandbox = this.#sandbox();
    const env = {
      ...baseEnv(this.lab.home),
      ...this.agent.env(this.lab, this.options.secretEnv, launch),
      ...spec.env,
      ...sandbox.env,
      [HOOK_URL_ENV]: endpoint.url,
      [HOOK_TOKEN_ENV]: endpoint.token,
      ABP_SESSION_ID: session,
    };
    return { argv: [...sandbox.argv, this.agent.program(), ...spec.args], env, cwd: spec.cwd ?? this.ws.cwd };
  }

  /** A launch the bridge asked for (session/create, resume, fork). */
  async #launchFromBridge(session: string, _request: LaunchRequest, spec: LaunchSpec) {
    // The bridge's spec is scrubbed: paths in it name placeholders.
    const real: LaunchSpec = { ...spec, args: spec.args.map((a) => this.rec.scrubber.unscrubText(a)), ...(spec.cwd ? { cwd: this.rec.scrubber.unscrubText(spec.cwd) } : { cwd: this.ws.cwd }) };
    // The recording's own flags, unless the bridge's launch already sets them (a resume with another model or mode).
    const key = (flag: string, value: string | undefined) => this.agent.flagKey?.(flag, value) ?? flag;
    const taken = new Set(real.args.map((a, i) => key(a, real.args[i + 1])));
    const mine = [...this.agent.model(this.options.launch).args, ...this.agent.args(this.ws, this.options.launch, this.#sandbox())];
    const extra: string[] = [];
    for (let i = 0; i < mine.length; i++) {
      const flag = mine[i]!;
      const value = mine[i + 1] !== undefined && !mine[i + 1]!.startsWith("-") ? mine[i + 1] : undefined;
      if (value !== undefined) i++;
      if (taken.has(key(flag, value))) this.rec.log(`launch from the bridge sets ${key(flag, value)}; the recording's value is left out`);
      else extra.push(flag, ...(value === undefined ? [] : [value]));
    }
    const process = this.#process(session, { ...real, args: [...real.args, ...extra] }, this.options.launch);
    if (!this.main) this.main = session;
    return { process, terminal: TERMINAL };
  }

  /** The session spec the product opens for a process it started. */
  sessionSpec(session: string, extra: Partial<SessionSpec> = {}): SessionSpec {
    const facts = Object.fromEntries(Object.entries(this.agent.facts(this.lab)).map(([k, v]) => [k, this.rec.scrubber.text(v)]));
    return {
      id: session,
      agent: this.agent.adapter.id,
      source: "terminal",
      agent_version: this.options.reportedVersion ?? this.options.version,
      title: this.agent.adapter.name,
      created_at: new Date().toISOString(),
      terminal: TERMINAL,
      run: this.#runs.get(session) ?? `pty-${this.#runs.size + 1}`,
      installed_hooks: [...this.agent.hookEvents],
      ...(Object.keys(facts).length > 0 ? { facts } : {}),
      ...extra,
    };
  }

  /** Starts the recorder (hook endpoint, bridge). The endpoint's random port reads as a fixed one in what is recorded. */
  async start(): Promise<void> {
    await this.rec.start();
    this.rec.scrubber.add({ from: this.rec.hookUrl, to: HOOK_URL, reverse: true });
  }

  /** The session the fixture holds, when not the main one (a fork). */
  exported?: string;

  /** Starts the agent as the product does and opens its session. */
  async launch(request: Omit<LaunchRequest, "abp_session" | "cwd"> = { mode: "new" }, spec: Partial<SessionSpec> = {}, launch?: LaunchOptions): Promise<string> {
    const session = productSessionId();
    if (!this.main) this.main = session;
    const process = this.command(session, request, launch);
    this.rec.log(
      `launch ${session}: ${process.argv
        .slice(process.argv.indexOf("--") + 1)
        .map((a) => (a.length > 60 ? `${a.slice(0, 57)}...` : a))
        .join(" ")}`,
    );
    this.#runs.set(session, `pty-${this.#runs.size + 1}`);
    this.rec.spawn(session, process, { cols: SIZE.cols, rows: SIZE.rows });
    await this.rec.open(this.sessionSpec(session, spec));
    return session;
  }

  /**
   * Starts the agent the way a user would, outside the product: no ABP
   * session id and no per-launch hooks; its hooks come from the (isolated)
   * global configuration, and the bridge opens an observed session when the
   * first one arrives. The terminal is the user's: the bridge does not see it.
   */
  async launchExternal(launch: LaunchOptions = this.options.launch): Promise<void> {
    const key = `external-${this.rec.processes.size + 1}`;
    const sandbox = this.#sandbox();
    const env = { ...baseEnv(this.lab.home), ...this.agent.env(this.lab, this.options.secretEnv, launch), ...sandbox.env };
    const argv = [...sandbox.argv, this.agent.program(), ...this.agent.model(launch).args, ...this.agent.args(this.ws, launch, sandbox)];
    this.rec.log(`launch external ${key}`);
    if (!this.main) this.main = key;
    this.rec.spawn(key, { argv, env, cwd: this.ws.cwd }, { cols: SIZE.cols, rows: SIZE.rows }, false);
    const opened = this.rec.notices.length;
    void this.rec
      .until("an observed session", () => this.rec.notices.slice(opened).some((n) => n.kind === "session_opened"), 600_000)
      .then(() => {
        const n = this.rec.notices.slice(opened).find((x) => x.kind === "session_opened");
        if (n?.kind !== "session_opened") return;
        this.rec.rekey(key, n.session.id);
        if (this.main === key) this.main = n.session.id;
        this.rec.log(`external process is session ${n.session.id}`);
      })
      .catch(() => undefined);
  }

  readonly #cleanups: (() => void)[] = [];
  /** The product's run id of each session's terminal. */
  readonly #runs = new Map<string, string>();

  /** The product restarts; the live terminals are reattached. */
  async restartBridge(): Promise<void> {
    const specs = [...this.rec.processes.values()].filter((p) => p.alive && p.bridged).map((p) => this.sessionSpec(p.session, { reattach: { run: this.#runs.get(p.session) ?? p.session } }));
    await this.rec.restart(specs);
  }

  /** The native session id of a session, from its hooks. */
  nativeId(session?: string): string {
    const s = session ?? this.main;
    for (let i = this.rec.hooks.length - 1; i >= 0; i--) {
      const h = this.rec.hooks[i]!;
      if (h.session !== s) continue;
      const id = this.agent.nativeId(h.payload);
      if (id !== undefined) return id;
    }
    throw new Error(`no native id for ${s}`);
  }

  /** The agent's configuration files in the isolated home, as text. */
  configSnapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const path of this.agent.configFiles(this.lab)) out[path] = existsSync(path) ? readFileSync(path, "utf8") : "";
    return out;
  }

  /** What changed in those files since `before` (lines added or removed), or "no". */
  configChanged(before: Record<string, string>): string {
    const after = this.configSnapshot();
    const changes: string[] = [];
    for (const [path, text] of Object.entries(after)) {
      const old = new Set((before[path] ?? "").split("\n"));
      const now = new Set(text.split("\n"));
      const noise = (l: string) => l.trim() === "" || (this.agent.configNoise?.test(l.trim()) ?? false);
      for (const l of now) if (!old.has(l) && !noise(l)) changes.push(`+ ${l.trim()}`);
      for (const l of old) if (!now.has(l) && !noise(l)) changes.push(`- ${l.trim()}`);
    }
    return changes.length === 0 ? "no" : this.rec.scrubber.text(changes.slice(0, 8).join("; "));
  }

  /** The test MCP server, copied into the lab, and how to start it. */
  mcpFormServer(): { command: string; args: string[] } {
    const dir = join(this.lab.lab, "bin");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "mcp-form-server.ts");
    writeFileSync(path, readFileSync(KIT.mcpFormServer));
    return { command: process.execPath, args: [path] };
  }

  /** Something to undo when the run ends (configuration a scenario added to the isolated home). */
  onCleanup(undo: () => void): void {
    this.#cleanups.push(undo);
  }

  /** A custom slash command where the agent reads them. */
  customCommand(name: string, description: string): void {
    const path = this.agent.commandFile(this.lab, this.ws, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `---\ndescription: ${description}\n---\n${description}\n`);
  }

  // ------------------------------------------------------------ waiting

  /** The process of a session (default: the main one). */
  p(session?: string): AgentProcess {
    const p = this.rec.processes.get(session ?? this.main);
    if (!p) throw new Error(`no process for ${session ?? this.main}`);
    return p;
  }

  screen(session?: string): string {
    return this.p(session).emulator.text();
  }

  async waitScreen(re: RegExp, timeoutMs = 60_000, session?: string): Promise<void> {
    await this.rec.until(`screen ${re}`, () => re.test(this.screen(session)), timeoutMs);
  }

  async waitScreenGone(re: RegExp, timeoutMs = 60_000, session?: string): Promise<void> {
    await this.rec.until(`no screen ${re}`, () => !re.test(this.screen(session)), timeoutMs);
  }

  /** Number of OSC reports so far, to wait for later ones. */
  oscMark(session?: string): number {
    return this.p(session).oscSeen.length;
  }

  /** Waits for an OSC 7501 state reported after `mark`. */
  async waitOsc(states: string | readonly string[], mark = 0, timeoutMs = 180_000, session?: string): Promise<string> {
    const wanted = typeof states === "string" ? [states] : states;
    let found = "";
    await this.rec.until(
      `OSC 7501 ${wanted.join("|")}`,
      () => {
        const hit = this.p(session)
          .oscSeen.slice(mark)
          .find((s) => wanted.includes(s.state));
        if (hit) found = hit.state;
        return hit !== undefined;
      },
      timeoutMs,
    );
    return found;
  }

  hookMark(): number {
    return this.rec.hooks.length;
  }

  /** Waits for a hook event after `mark`; returns its payload. */
  async waitHook(event: string, mark = 0, timeoutMs = 180_000): Promise<Record<string, unknown>> {
    let payload: Record<string, unknown> = {};
    await this.rec.until(
      `hook ${event}`,
      () => {
        const hit = this.rec.hooks.slice(mark).find((h) => h.event === event);
        if (hit) payload = hit.payload;
        return hit !== undefined;
      },
      timeoutMs,
    );
    return payload;
  }

  /** Waits until neither the screen nor followed files changed for `ms` (spinners that keep drawing the same text do not count). */
  async quiet(ms = 1500, timeoutMs = 60_000, session?: string): Promise<void> {
    let sizes = this.rec.followedSizes();
    let text = this.screen(session);
    let since = Date.now();
    await this.rec.until(
      `quiet for ${ms} ms`,
      () => {
        const now = this.rec.followedSizes();
        const shown = this.screen(session);
        if (now !== sizes || shown !== text) {
          sizes = now;
          text = shown;
          since = Date.now();
        }
        return Date.now() - since >= ms;
      },
      timeoutMs,
    );
    await this.rec.settle();
  }

  /** Waits until the input box takes text and the agent is not working. */
  async ready(timeoutMs = 120_000, session?: string): Promise<void> {
    await this.rec.until(
      "the input box",
      () => {
        const p = this.p(session);
        const state = p.state;
        if (!p.alive) throw new Error(`the agent exited with ${p.exitCode} before its input box was ready:\n${p.emulator.text().trim()}`);
        // A terminal the bridge does not see has nobody answering the OSC 7501 probe: some agents then report nothing.
        if (!p.bridged && p.oscSeen.length === 0) return this.agent.ready(p.emulator.text());
        return this.agent.ready(p.emulator.text()) && (state === "idle" || state === "done");
      },
      timeoutMs,
    );
  }

  async exited(timeoutMs = 30_000, session?: string): Promise<number | null> {
    const p = this.p(session);
    await this.rec.until("the agent exited", () => !p.alive, timeoutMs);
    return p.exitCode ?? null;
  }

  // ------------------------------------------------------------ acting

  keys(...names: string[]): void {
    this.rec.keys(this.main, ...names);
  }

  keysTo(session: string, ...names: string[]): void {
    this.rec.keys(session, ...names);
  }

  paste(text: string, session?: string): void {
    this.rec.paste(session ?? this.main, text);
  }

  type(text: string, note?: string, session?: string): void {
    this.rec.typeText(session ?? this.main, text, note);
  }

  /** Pastes text, waits until the input box shows it, then presses Enter. */
  async submit(text: string, session?: string): Promise<void> {
    const before = this.screen(session);
    this.paste(text, session);
    const head = text.split("\n")[0]!.slice(0, 24);
    await this.rec
      .until(
        "the pasted text",
        () => {
          const now = this.screen(session);
          return now !== before && (now.includes(head) || /\[Paste|Pasted/.test(now));
        },
        10_000,
      )
      .catch(() => this.rec.log("the pasted text did not show; pressing Enter anyway"));
    this.rec.keys(session ?? this.main, "enter");
  }

  /**
   * One turn: submits `text`, waits for the agent to start working and to end
   * its turn (OSC 7501 `done` or `idle`, or `blocked` when `blocked` is set).
   */
  async turn(text: string, options: { blocked?: boolean; timeoutMs?: number; session?: string } = {}): Promise<string> {
    if (!this.p(options.session).bridged && this.p(options.session).oscSeen.length === 0) {
      // No OSC 7501 (nobody answered the probe): the agent's Stop hook ends the turn.
      const hooks = this.hookMark();
      await this.submit(text, options.session);
      await this.waitHook(this.agent.dialect.hooks.stop, hooks, options.timeoutMs ?? 240_000);
      return "done";
    }
    const mark = this.oscMark(options.session);
    const hooks = this.hookMark();
    await this.submit(text, options.session);
    await this.#started(mark, hooks, options.session);
    const seen = this.p(options.session).oscSeen;
    const working = seen.findIndex((o, i) => i >= mark && o.state === "working");
    const end = await this.waitOsc(options.blocked ? ["done", "idle", "blocked"] : ["done", "idle"], working >= 0 ? working + 1 : mark, options.timeoutMs ?? 240_000, options.session);
    return end;
  }

  /** The turn started: a `working` report after `mark`, or (when the agent already reported `working`, as some do while they warm up) a prompt hook after `hooks`. */
  #started(mark: number, hooks: number, session?: string): Promise<void> {
    const prompt = this.agent.dialect.hooks.prompt;
    return this.rec.until(
      "the turn to start",
      () =>
        this.p(session)
          .oscSeen.slice(mark)
          .some((o) => o.state === "working") || this.rec.hooks.slice(hooks).some((h) => prompt.includes(h.event)),
      60_000,
    );
  }

  /**
   * After Enter was pressed on a prompt (marks taken before): waits for the
   * turn to start (a `working` report, or the prompt hook when the agent
   * already reported `working`), then for one of `end` after it.
   */
  async turnDone(mark: number, hooks: number, end: readonly string[] = ["done", "idle"], timeoutMs = 240_000, session?: string): Promise<string> {
    await this.#started(mark, hooks, session);
    const working = this.p(session).oscSeen.findIndex((o, i) => i >= mark && o.state === "working");
    return this.waitOsc(end, working >= 0 ? working + 1 : mark, timeoutMs, session);
  }

  /** Saves the current screen (scrubbed) as `screens/<n>-<label>.json`. */
  async snap(label: string, session?: string): Promise<void> {
    const p = this.p(session);
    await p.emulator.drained();
    const screen = this.rec.scrubScreen(p.emulator.snapshot());
    const n = String(this.snaps.length + 1).padStart(3, "0");
    this.snaps.push({ name: `${n}-${label}.json`, screen });
    writeFileSync(join(this.options.runDir, `screen-${n}-${label}.txt`), screen.lines.join("\n"));
  }

  /** Leaves the agent its normal way, waits for it to exit and for the product to report it. */
  async exit(session?: string): Promise<void> {
    const s = session ?? this.main;
    const p = this.p(s);
    if (!p.alive) return;
    await this.agent.exit(this, s);
    // The product has told the bridge the process ended (after reading its last writes).
    if (p.bridged) await this.rec.until("the exit reported", () => this.rec.closed.has(p.session), 30_000);
  }

  // ------------------------------------------------------------ scenario steps

  /** One turn, then the quiet after it and a snapshot. Returns how the turn ended. */
  async ask(text: string, label = "answered", session?: string): Promise<string> {
    const end = await this.turn(text, session === undefined ? {} : { session });
    return this.#settleTurn(end, label, session);
  }

  /** The number of the first numbered dialog option on the screen whose label matches. */
  option(label: RegExp, session?: string): string | undefined {
    return option(this.screen(session), label);
  }

  /** Presses the number of a dialog option, found by its label; again if the screen did not react (a dialog that did not take keys yet). */
  async choose(label: RegExp, session?: string): Promise<void> {
    await this.rec.until(`an option ${label}`, () => option(this.screen(session), label) !== undefined, 30_000);
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = this.screen(session);
      this.rec.keys(session ?? this.main, option(before, label)!);
      const reacted = await this.rec
        .until("the dialog to react", () => this.screen(session) !== before, 4000)
        .then(
          () => true,
          () => false,
        );
      if (reacted) return;
      this.rec.log(`the dialog did not react to the option ${label}; pressing it again`);
    }
  }

  /** Waits for OSC 7501 `blocked` after `mark`, then for the dialog's choices on the screen. */
  async blocked(mark: number, label: string, timeoutMs = 180_000): Promise<void> {
    // OSC 7501 `blocked`, or a dialog the bridge read from the screen (some agents show one after the turn ended).
    await this.rec.until(
      "a dialog",
      () =>
        this.p()
          .oscSeen.slice(mark)
          .some((o) => o.state === "blocked") || this.rec.engine.openInteractions(this.main).some((i) => i.state === "pending"),
      timeoutMs,
    );
    const shown = this.agent.dialect.dialogShown ?? ((screen: string) => /^\s*[❯›>]?\s*\d+\.\s+\S/m.test(screen));
    await this.rec.until("the dialog's choices", () => shown(this.screen()), 15_000).catch(() => this.rec.log("no choices on the dialog"));
    await this.quiet(600, 15_000).catch(() => undefined);
    await this.snap(label);
  }

  /** Submits and waits until the agent shows a dialog (OSC 7501 `blocked`). Returns the OSC mark after it. */
  async untilDialog(text: string, label = "dialog"): Promise<number> {
    const mark = this.oscMark();
    await this.submit(text);
    await this.blocked(mark, label);
    return this.oscMark();
  }

  /** After a dialog was answered: the turn goes on and ends. */
  async afterAnswer(mark: number, label = "answered"): Promise<void> {
    await this.waitOsc(["done", "idle"], mark, 240_000);
    await this.quiet();
    await this.snap(label);
  }

  /** Waits until a command runs: the agent works and its tool hook (after the hook mark `hooks`) arrived. A running command keeps its timer moving: no wait for a quiet screen. */
  async toolRunning(mark: number, hooks: number): Promise<void> {
    // A `working` report, or the prompt hook when the agent still reported `working` from warming up.
    await this.#started(mark, hooks);
    await this.waitHook(this.agent.dialect.hooks.tool, hooks, 120_000);
    await this.p().emulator.drained();
  }

  /** Types a slash command at the input box and submits it. */
  async slash(command: string, session?: string): Promise<void> {
    const before = this.screen(session);
    this.type(command, undefined, session);
    // The typed command on the screen (other text may name the command already).
    await this.rec
      .until(
        `${command} typed`,
        () => {
          const now = this.screen(session);
          return now !== before && now.includes(command);
        },
        10_000,
      )
      .catch(() => undefined);
    // The completion menu may be open: Enter runs what is typed (or the highlighted completion, which is the same command).
    const still = this.agent.dialect.stillTyped;
    for (let attempt = 0; attempt < 3; attempt++) {
      const typed = this.screen(session);
      this.rec.keys(session ?? this.main, "enter");
      if (!still) return;
      const gone = await this.rec
        .until("the command to leave the input box", () => this.screen(session) !== typed && !still(this.screen(session), command), 2_000)
        .then(
          () => true,
          () => false,
        );
      if (gone) return;
      this.rec.log(`${command} stayed in the input box; Enter again`);
    }
  }

  /** Enters plan mode in place. */
  async planMode(): Promise<void> {
    await this.agent.dialect.planMode(this);
    await this.snap("plan-mode");
  }

  /** A client that subscribes to the main session (and its terminal). */
  async observer(terminal = false): Promise<RecClient> {
    const client = await this.rec.connect("phone");
    await client.call("session/subscribe", { session: this.main, ...(terminal ? { terminal: true } : {}) });
    return client;
  }

  /**
   * Opens the agent's rewind view (Esc twice on an empty input box) and goes
   * back to before the prompt `prompt`; where the agent then asks what to
   * restore, `restore` picks the option.
   */
  async rewindTo(prompt: string, restore: RegExp = /^Restore conversation$/i): Promise<void> {
    const { view, list, restore: asks } = this.agent.dialect.rewind;
    this.keys("escape");
    await this.quiet(300, 5000).catch(() => undefined);
    this.keys("escape");
    await this.rec.until("the rewind view", () => view.test(this.screen()), 10_000);
    await this.quiet(500, 10_000).catch(() => undefined);
    await this.snap("rewind-view");
    if (list) {
      const shown = () => {
        const lines = this.screen().split("\n");
        return lines.slice(lines.findIndex((l) => list.test(l)));
      };
      const selected = () => shown().some((l) => new RegExp(`^\\s*[❯>]\\s*${prompt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(l));
      for (let i = 0; i < 4 && !selected(); i++) {
        this.keys("up");
        await this.quiet(300, 5000).catch(() => undefined);
      }
      if (!selected()) this.note(`the rewind view did not select "${prompt}"`);
      await this.snap("rewind-picked");
    }
    this.keys("enter");
    await this.quiet(800, 10_000).catch(() => undefined);
    if (asks && option(this.screen(), restore)) {
      await this.snap("rewind-options");
      await this.choose(restore);
    }
    // Reopening the thread can leave the transcript view quiet through a SessionEnd hook.
    await this.waitScreenGone(view);
    await this.quiet(1500, 20_000).catch(() => undefined);
    await this.snap("rewound");
  }

  // ------------------------------------------------------------ finishing

  /** Stops everything, closes the sessions, writes and checks the fixture. Returns the fixture directory. */
  async finish(out: string): Promise<{ dir: string; problems: string[] }> {
    for (const proc of this.rec.processes.values()) if (proc.alive) await this.exitOrKill(proc.session);
    await this.rec.drainFiles();
    await this.rec.until("exits reported", () => [...this.rec.processes.values()].every((p) => !p.bridged || this.rec.closed.has(p.session)), 30_000).catch(() => undefined);
    for (const session of this.rec.engine.sessions()) {
      if (this.rec.closed.has(session)) continue;
      const p = this.rec.processes.get(session);
      await this.rec.bridge.closeSession(session, p ? `agent exited with ${p.exitCode}` : "recording ended");
    }
    await this.rec.stop();
    this.cleanup();
    return this.#write(out);
  }

  /** Undoes what the run changed in the isolated home (global hooks for an external session). Safe to call twice. */
  cleanup(): void {
    for (const undo of this.#cleanups.splice(0)) undo();
  }

  async exitOrKill(session: string): Promise<void> {
    try {
      await this.exit(session);
    } catch (error) {
      this.rec.log(`exit failed: ${(error as Error).message.split("\n")[0]}; killing`);
      this.p(session).kill();
      await this.p(session).exited;
    }
  }

  async #write(out: string): Promise<{ dir: string; problems: string[] }> {
    const dir = join(out, this.agent.adapter.id, this.options.version, this.options.scenario);
    // Staged under the same agent/version/scenario path, which the fixture loader checks against meta.json.
    const staging = join(this.options.runDir, "fixture", this.agent.adapter.id, this.options.version, this.options.scenario);
    const exported = await exportSession(this.rec.store, this.exported ?? this.main, { cols: SIZE.cols, rows: SIZE.rows });
    if (!exported.ok) throw new Error(exported.error);
    this.#stage(staging, exported.value);
    const problems = this.#check(staging);
    if (problems.length === 0) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(join(dir, ".."), { recursive: true });
      cpSync(staging, dir, { recursive: true });
    }
    writeFileSync(join(this.options.runDir, "problems.txt"), problems.join("\n"));
    return { dir, problems };
  }

  /** Writes the fixture's files under `staging`. */
  #stage(staging: string, exported: Record<string, string>): void {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(join(staging, "screens"), { recursive: true });
    const jsonl = (values: readonly unknown[]) => values.map((v) => `${JSON.stringify(v)}\n`).join("");
    const config = this.rec.config;
    const reduced = this.options.launch.motion !== "default" && this.agent.motion !== undefined;
    const notes = [...(reduced ? [`animations off (${this.agent.motion})`] : []), ...this.notes];
    if (this.#sandboxPrefix?.labOnly) notes.push("The macOS sandbox denies reads of the real home and confines regular file writes to the lab.");
    const meta = {
      agent: this.agent.adapter.id,
      agent_version: this.options.version,
      source: "terminal",
      cols: SIZE.cols,
      rows: SIZE.rows,
      description: this.options.description,
      home: HOME,
      hook_token: HOOK_TOKEN,
      ...(Object.keys(config).length > 0 ? { config } : {}),
      model: this.agent.model(this.options.launch).label,
      permissions: this.options.launch.permissions,
      session: this.exported ?? this.main,
      ...(this.rec.restarts.length > 0 ? { restarts: this.rec.restarts } : {}),
      ...(notes.length > 0 ? { notes: notes.map((n) => this.rec.scrubber.text(n)) } : {}),
    };
    writeFileSync(join(staging, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
    writeFileSync(join(staging, "bridge.jsonl"), jsonl(this.rec.inputs.map((i) => BridgeInputSchema.encode(i))));
    writeFileSync(join(staging, "raw.jsonl"), exported["raw.jsonl"]!);
    if (exported["term.cast"] !== undefined) writeFileSync(join(staging, "term.cast"), exported["term.cast"]);
    writeFileSync(join(staging, "expected.writes.jsonl"), jsonl(agentWrites(this.rec.outputs)));
    writeFileSync(join(staging, "inputs.json"), `${JSON.stringify({ actions: this.rec.typed }, null, 2)}\n`);
    for (const s of this.snaps) writeFileSync(join(staging, "screens", s.name), `${JSON.stringify(s.screen)}\n`);
    if (this.snaps.length === 0) rmSync(join(staging, "screens"), { recursive: true });
  }

  /** Everything wrong with the staged fixture: the replay must reproduce it, and nothing of the machine may be left in it. */
  #check(staging: string): string[] {
    const problems: string[] = [];
    // The replay must reproduce what was recorded.
    const fixture = loadFixture(nodeFs, staging);
    if (!fixture.ok) problems.push(`load: ${fixture.error}`);
    else {
      const replay = runBridgeReplay(this.agent.adapter, fixture.value);
      if (replay.kind === "fail") problems.push(`replay: ${JSON.stringify(replay.mismatches).slice(0, 2000)}`);
    }
    // Nothing of the machine left over, nor the host's time zone.
    const zone = hostZone();
    for (const file of listFiles(staging)) {
      const text = readFileSync(file, "utf8");
      const name = file.slice(staging.length + 1);
      for (const f of leftovers(name, text)) problems.push(`leftover: ${f.path}:${f.line} ${f.rule}${f.encoded ? " (base64)" : ""}`);
      if (zone && text.includes(zone)) problems.push(`time zone: ${name}`);
    }
    // No line of a global instruction file in what the agent recorded or what was saved.
    problems.push(
      ...leakCheck(
        [this.lab.home, staging],
        this.options.profiles.flatMap((p) => p.instructions),
      ),
    );
    return problems;
  }
}

/** Files under a directory, recursively. */
function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

/** Signature lines of global instruction files found under the directories (reported by file and line number, not verbatim). */
function leakCheck(dirs: readonly string[], instructions: readonly string[]): string[] {
  const signatures = globalSignatures(instructions);
  const problems: string[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of listFiles(dir)) {
      if (statSync(file).size > 64 << 20) continue;
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const sig of signatures) {
        sig.lines.forEach((line, i) => {
          if (text.includes(line)) problems.push(`leak: line ${i + 1} of ${sig.file} found in ${file}`);
        });
      }
    }
  }
  return problems;
}
