// Real launcher, bridge, hub and database. Simulate only what the agent writes to its PTY and hook endpoint.
import { expect } from "bun:test";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import claude, { TESTED_VERSIONS } from "@agent-bridge/adapter-claude-code";
import shell from "@agent-bridge/adapter-shell";
import { isJsonObject, JsonObjectSchema, utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { AGENT_CATALOG } from "../../src/node/agents/catalog.js";
import type { NodeRuntime } from "../../src/node/runtime.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { NODE_DEFAULT_COLS, NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import type { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import type { FakeProgram, FakeProgramExit, FakeStartRequest } from "../node/terminal-hosts/fake-host.js";
import { readResult } from "./case.js";
import { ids, modelAgent } from "./fixtures.js";
import type { Subscriber } from "./topics.js";

export const claudeId = modelAgent;
const nativeId = "33cd3d4b-2d9c-4acb-bda4-c2bb199bd119";
const version = TESTED_VERSIONS[0] ?? "2.1.322";
const endpoint = "https://service.invalid/anthropic";

export class ModelPty implements FakeProgram {
  readonly stopped = Promise.withResolvers<void>();
  readonly writes: string[] = [];
  readonly #data = new Set<(data: Uint8Array) => void>();
  readonly #exit = new Set<(exit: FakeProgramExit) => void>();
  readonly #written = new Map<string, () => void>();
  #alive = true;

  constructor(
    readonly pid: number,
    readonly initial?: string,
  ) {}

  write(bytes: Uint8Array): void {
    this.writes.push(utf8Decode(bytes));
    for (const [text, seen] of this.#written) {
      if (!this.writes.join("").includes(text)) continue;
      this.#written.delete(text);
      seen();
    }
  }

  written(text: string): Promise<void> {
    if (this.writes.join("").includes(text)) return Promise.resolve();
    const written = Promise.withResolvers<void>();
    this.#written.set(text, written.resolve);
    return written.promise;
  }

  output(text: string): void {
    for (const listen of this.#data) listen(utf8Encode(text));
  }

  ready(): void {
    const rule = "─".repeat(NODE_DEFAULT_COLS);
    this.output("\x1b[2J\x1b[H" + rule + "\r\n❯ \r\n" + rule + "\r\n");
  }

  exit(): void {
    if (!this.#alive) return;
    this.#alive = false;
    for (const listen of this.#exit) listen({ exitCode: 0 });
  }

  resize(): void {
    // Layout is not synthesized by the test PTY.
  }

  kill(): void {
    this.stopped.resolve();
  }

  onData(listen: (data: Uint8Array) => void): () => void {
    this.#data.add(listen);
    if (this.initial !== undefined) this.output(this.initial);
    return () => this.#data.delete(listen);
  }

  onExit(listen: (exit: FakeProgramExit) => void): () => void {
    this.#exit.add(listen);
    return () => this.#exit.delete(listen);
  }

  close(): void {
    // The test controls when the process exits.
  }
}

interface Spawn {
  readonly request: FakeStartRequest;
  readonly settingsPath?: string | undefined;
  readonly env?: ReturnType<typeof JsonObjectSchema.parse> | undefined;
  readonly pty: ModelPty;
}

export const deviceCode = "ABCD-EFGH";
export const loginUrl = "https://login.invalid/activate";

export class ModelHarness {
  readonly launches: Spawn[] = [];
  readonly logs: string[] = [];
  readonly project: string;
  readonly subdir: string;
  signedIn = false;
  rejectKey?: string;
  onSpawn?: (request: FakeStartRequest) => Promise<void>;

  constructor(readonly f: RealHubNodeFixture) {
    this.project = join(f.homeDir, "project");
    this.subdir = join(this.project, "docs");
  }

  async start(): Promise<NodeRuntime> {
    await mkdir(this.subdir, { recursive: true });
    const log = createLogger({ now: () => this.f.clock.now(), minLevel: "debug", write: (line) => this.logs.push(line) });
    await this.f.startHub(log);
    const descriptor = AGENT_CATALOG[claudeId];
    if (descriptor === undefined) throw new Error("missing Claude Code catalog entry");
    const node = await this.f.startNode({
      log,

      adapters: [claude, shell],
      catalog: {
        ...AGENT_CATALOG,
        [claudeId]: { ...descriptor, installCommand: { program: "fixture-install", args: [claudeId] }, loginCommand: { program: "fixture-login", args: [claudeId] } },
      },
      runner: {
        exec: async (program, args) => {
          if (program !== descriptor.binary) return { exitCode: 127, stdout: "", stderr: "", notFound: true };
          if (args[0] === "--version") return { exitCode: 0, stdout: version, stderr: "" };
          return this.signedIn ? { exitCode: 0, stdout: '{"loggedIn":true}', stderr: "" } : { exitCode: 1, stdout: "Not logged in", stderr: "" };
        },
      },
      configure: async (runtime) => {
        await runtime.repos.register(this.project, "added", ids.plainWorkspace);
      },
      beforeSpawn: async (request) => {
        await this.onSpawn?.(request);
        const settings = await loadSettings(request);
        const pty = new ModelPty(7000 + this.launches.length, request.program === "fixture-login" ? "Open " + loginUrl + "\r\nEnter code " + deviceCode + "\r\n" : undefined);
        this.launches.push({ request, ...settings, pty });
        if (this.rejectKey !== undefined && settings.env?.ANTHROPIC_AUTH_TOKEN === this.rejectKey) {
          // Test that even a process error containing a key is reduced to a stable error code.
          throw Object.assign(new Error(this.rejectKey), { code: "EIO" });
        }
      },
      makePty: (request) => {
        const launched = this.launches.at(-1);
        if (launched?.request !== request) throw new Error("no prepared fake PTY");
        return launched.pty;
      },
    });
    await this.f.waitForLinks(node);
    await this.f.wire.settled();
    return node;
  }

  async tick(node: NodeRuntime): Promise<void> {
    await node.bridge.idle();
    await this.f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
    await node.bridge.idle();
    await node.store.flush();
    // Switching reads the summary on the hub. Wait for the hub to process the shipped frames.
    await this.f.wire.settled();
    await this.f.hub.idle();
  }

  async hook(node: NodeRuntime, session: string, event = "SessionStart", fields: Record<string, string> = {}): Promise<void> {
    const response = await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ hook_event_name: event, session_id: nativeId, cwd: this.subdir, ...fields })));
    expect(response.status).toBe(200);
  }

  last(): Spawn {
    const last = this.launches.at(-1);
    if (last === undefined) throw new Error("no launched terminal");
    return last;
  }

  /** Wait for the real launcher teardown before advancing the fake clock for the coalesced summary. */
  async exit(node: NodeRuntime, session: string, pty: ModelPty): Promise<void> {
    const closed = Promise.withResolvers<void>();
    const off = node.bridge.onInput((input) => {
      if (input.type === "close_session" && input.session === session) closed.resolve();
    });
    try {
      pty.exit();
      await closed.promise;
      await this.tick(node);
    } finally {
      off();
    }
  }
}

async function loadSettings(request: FakeStartRequest): Promise<Pick<Spawn, "settingsPath" | "env">> {
  const path = request.args[request.args.indexOf("--settings") + 1];
  if (path === undefined || !path.startsWith("/") || !request.args.includes("--settings")) return {};
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  const settings = JsonObjectSchema.parse(JSON.parse(await readFile(path, "utf8")));
  expect(settings.hooks).toBeUndefined();
  return { settingsPath: path, env: isJsonObject(settings.env) ? settings.env : undefined };
}

export async function addService(client: Subscriber, name: string, apiKey: string) {
  const reply = await client.call(opMethod("provider/create"), { request_id: name, name, agent: claudeId, config_text: `ANTHROPIC_BASE_URL=${endpoint}\nANTHROPIC_AUTH_TOKEN=${apiKey}` });
  const provider = readResult(reply, OPS["provider/create"].result).provider.id;
  for (const model of ["deepseek-flash", "deepseek-v4-pro"]) {
    readResult(
      await client.call(opMethod("model/create"), {
        request_id: name + "/" + model,
        provider,
        name: model,
        context_window: 1048576,
        efforts: ["low", "high"],
        default_effort: "high",
        image_input: model === "deepseek-flash",
      }),
      OPS["model/create"].result,
    );
  }
  return provider;
}

export function createWith(client: Subscriber, requestId: string, service?: string, model?: string) {
  return client.call(opMethod("session/create"), {
    request_id: requestId,
    agent: claudeId,
    device: ids.personalDevice,
    place: { workspace: ids.plainWorkspace },
    subdir: "docs",
    ...(service === undefined ? {} : { service }),
    ...(model === undefined ? {} : { config: { model } }),
  });
}
