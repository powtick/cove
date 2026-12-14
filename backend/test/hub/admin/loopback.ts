// Real CLI and WebSocket clients, and a synthetic terminal that waits for actual submitted input.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isJsonObject, type JsonObject, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { encodeRpc, FrameDecoder, FrameKind, request } from "@agent-bridge/wire";
import type * as z from "zod";

import { runHubAdminCommand } from "../../../src/hub/admin/cli.js";
import { parseConnectLink } from "../../../src/ops/index.js";
import { createBunWsDialer, type WsConnection } from "../../../src/platform/socket.js";
import type { FakeProgram, FakeProgramExit } from "../../node/terminal-hosts/fake-host.js";

const CLI = fileURLToPath(new URL("../../../src/cli.ts", import.meta.url));
const DEVICE_FIXTURE = fileURLToPath(new URL("./cli-device-fixture.ts", import.meta.url));

/** Setup exercises the executable, its argument dispatch and local enrollment in a separate process. */
export async function hubSetup(home: string, args: readonly string[]) {
  const child = spawn(process.execPath, ["--conditions=source", "--no-env-file", "--preload", DEVICE_FIXTURE, CLI, "hub", "setup", ...args], {
    env: { HOME: home, COVE_HOME: home, PATH: Bun.env.PATH },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    stdout += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    stderr += text;
  });
  const result = Promise.withResolvers<number>();
  child.once("error", result.reject);
  child.once("close", (code) => result.resolve(code ?? 1));
  child.stdin.once("error", result.reject);
  child.stdin.end();
  return { code: await result.promise, stdout, stderr };
}

/** These commands use the real CLI handler and admin socket on each side of setup. */
export async function hubAdmin(command: "status" | "pair", dataDir: string, nodeDir: string, version: string) {
  let stdout = "";
  let stderr = "";
  const code = await runHubAdminCommand(
    [command, "--data", dataDir, "--json"],
    { dataDir, nodeDir, inherited: {} },
    {
      version,
      isTTY: false,
      out: (text) => {
        stdout += text;
      },
      err: (text) => {
        stderr += text;
      },
    },
  );
  return { code, stdout, stderr };
}

interface Awaiter {
  readonly match: (message: JsonObject) => boolean;
  readonly resolve: (message: JsonObject) => void;
  readonly reject: (error: Error) => void;
}

export class LoopbackClient {
  readonly #messages: JsonObject[] = [];
  readonly #waiting = new Set<Awaiter>();
  readonly closed: Promise<{ code?: number; reason?: string }>;
  #id = 0;

  constructor(readonly socket: WsConnection) {
    const decoder = new FrameDecoder();
    socket.onBinary((bytes) => {
      for (const frame of decoder.push(bytes).frames) {
        if (frame.kind !== FrameKind.Rpc) continue;
        const message: unknown = JSON.parse(utf8Decode(frame.payload));
        if (!isJsonObject(message)) continue;
        const waiter = [...this.#waiting].find((w) => w.match(message));
        if (waiter === undefined) this.#messages.push(message);
        else {
          this.#waiting.delete(waiter);
          waiter.resolve(message);
        }
      }
    });
    const stopped = Promise.withResolvers<{ code?: number; reason?: string }>();
    this.closed = stopped.promise;
    socket.onClose((info) => {
      stopped.resolve(info);
      for (const waiter of this.#waiting) waiter.reject(new Error("client socket closed: " + info.reason));
      this.#waiting.clear();
    });
  }

  static async dial(link: string, token: string) {
    const parsed = parseConnectLink(link);
    if (!parsed.ok || parsed.target.addrs[0] === undefined) throw new Error("not a connect link");
    const { fingerprint, addrs } = parsed.target;
    return new LoopbackClient(await createBunWsDialer().dial({ url: "wss://" + addrs[0] + "/abp", fingerprint, bearerToken: token }));
  }

  next(match: (message: JsonObject) => boolean): Promise<JsonObject> {
    const index = this.#messages.findIndex(match);
    const present = index < 0 ? undefined : this.#messages.splice(index, 1)[0];
    if (present !== undefined) return Promise.resolve(present);
    const pending = Promise.withResolvers<JsonObject>();
    this.#waiting.add({ match, resolve: pending.resolve, reject: pending.reject });
    return pending.promise;
  }

  async call<T>(method: string, params: JsonObject, schema: z.ZodType<T>): Promise<T> {
    const id = ++this.#id;
    const answer = this.next((message) => message.id === id);
    this.socket.sendBinary(encodeRpc(request(id, method, params)));
    const message = await answer;
    if (message.error !== undefined) throw new Error(method + " refused: " + JSON.stringify(message.error));
    return schema.parse(message.result);
  }
}

export class SyntheticPty implements FakeProgram {
  readonly pid = 8001;
  readonly #data = new Set<(bytes: Uint8Array) => void>();
  #exit: ((outcome: FakeProgramExit) => void) | undefined;
  #written = "";
  #wait: { readonly text: string; readonly done: () => void } | undefined;

  submit(text: string): Promise<void> {
    if (this.#wait !== undefined) throw new Error("already waiting for input");
    const ready = Promise.withResolvers<void>();
    this.#wait = { text, done: ready.resolve };
    this.#checkInput();
    return ready.promise;
  }

  write(bytes: Uint8Array): void {
    this.#written += utf8Decode(bytes);
    this.#checkInput();
  }

  #checkInput(): void {
    const wait = this.#wait;
    if (wait === undefined) return;
    const start = this.#written.indexOf(wait.text);
    if (start < 0) return;
    const enter = this.#written.indexOf("\r", start + wait.text.length);
    if (enter < 0) return;
    this.#written = this.#written.slice(enter + 1);
    this.#wait = undefined;
    wait.done();
  }

  output(text: string): void {
    for (const listener of this.#data) listener(utf8Encode(text));
  }

  resize(): void {
    // There is no display surface to resize.
  }
  kill(): void {
    this.#exit?.({ exitCode: 0 });
  }

  onData(listener: (bytes: Uint8Array) => void): () => void {
    this.#data.add(listener);
    return () => this.#data.delete(listener);
  }

  onExit(listener: (outcome: FakeProgramExit) => void): () => void {
    this.#exit = listener;
    return () => {
      this.#exit = undefined;
    };
  }

  close(): void {
    this.#data.clear();
    this.#exit = undefined;
  }
}
