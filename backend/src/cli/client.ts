// Local CLI client connecting to `~/.cove/node/cli.sock` over newline-delimited JSON.
import type { JsonValue } from "@agent-bridge/protocol";

import { callTimeoutMs } from "../ops/call-timeout.js";
import { cliWriteId, lostCliReply } from "../ops/cli-session.js";
import { type Scheduler, systemScheduler } from "../platform/clock.js";
import { createBunUnixTransport, type UnixLineConnection, type UnixSocketTransport } from "../platform/socket.js";
import { NODE_REQUEST_TIMEOUT_MS } from "../shared/constants.js";
import { type CliHookReply, CliHookReplySchema, type CliSocketRequest, type CliSocketResponse, CliSocketResponseSchema } from "../shared/schemas/cli-socket.js";
import type { CliError } from "./output.js";

export interface CliClientOptions {
  readonly socketPath: string;
  readonly transport?: UnixSocketTransport;
  readonly scheduler?: Scheduler;
  readonly timeoutMs?: number;
  readonly nextId?: () => string;
}

export type CliClientResult = { readonly ok: true; readonly result: JsonValue } | { readonly ok: false; readonly error: CliError };

export class CliSocketClient {
  readonly #socketPath: string;
  readonly #transport: UnixSocketTransport;
  readonly #scheduler: Scheduler;
  readonly #timeoutMs: number | undefined;
  readonly #nextId: () => string;
  #seq = 0;

  constructor(options: CliClientOptions) {
    this.#socketPath = options.socketPath;
    this.#transport = options.transport ?? createBunUnixTransport();
    this.#scheduler = options.scheduler ?? systemScheduler;
    this.#timeoutMs = options.timeoutMs;
    this.#nextId = options.nextId ?? (() => `cli-${++this.#seq}`);
  }

  call(args: { readonly op: string; readonly params: JsonValue; readonly files?: readonly string[]; readonly sessionId?: string }): Promise<CliClientResult> {
    const req: CliSocketRequest = {
      id: this.#nextId(),
      kind: "call",
      op: args.op,
      params: args.params,
      ...(args.files && { files: [...args.files] }),
      ...(args.sessionId === undefined ? {} : { session_id: args.sessionId }),
    };
    return this.#send(req, this.#timeoutMs ?? callTimeoutMs(args.op));
  }

  async hook(
    args: Omit<Extract<CliSocketRequest, { kind: "hook" }>, "kind" | "id"> | Omit<Extract<CliSocketRequest, { kind: "terminal_hook" }>, "kind" | "id">,
    connection?: UnixLineConnection,
  ): Promise<CliHookReply | undefined> {
    const id = this.#nextId();
    const request = "terminal" in args ? { ...args, id, kind: "terminal_hook" as const } : { ...args, id, kind: "hook" as const };
    const reply = await this.#send(request, this.#timeoutMs ?? NODE_REQUEST_TIMEOUT_MS, connection);
    if (!reply.ok) return undefined;
    const parsed = CliHookReplySchema.safeParse(reply.result);
    return parsed.success ? parsed.data : undefined;
  }

  #send(req: CliSocketRequest, timeoutMs: number, connected?: UnixLineConnection): Promise<CliClientResult> {
    const pending = Promise.withResolvers<CliClientResult>();
    let connection: UnixLineConnection | undefined;
    let finished = false;
    let dispatchedId: string | undefined;
    const finish = (outcome: CliClientResult) => {
      if (finished) return;
      finished = true;
      pending.resolve(outcome);
    };
    const timer = this.#scheduler.scheduleOnce(() => {
      finish({ ok: false, error: lostCliReply(dispatchedId, "local node timed out waiting for response") });
    }, timeoutMs);
    (connected ? Promise.resolve(connected) : this.#transport.connect(this.#socketPath))
      .then((conn) => {
        if (finished) return conn.close();
        connection = conn;
        conn.onLine((line) => {
          const parsed = parseResponse(line);
          if (!parsed.ok) return finish({ ok: false, error: { name: "internal", retryable: false, message: parsed.message } });
          if (parsed.response.id !== req.id) return;
          if (parsed.response.ok) finish({ ok: true, result: parsed.response.result });
          else finish({ ok: false, error: parsed.response.error });
        });
        conn.onClose(() => {
          finish({ ok: false, error: lostCliReply(dispatchedId, "connection to local cove node closed before reply") });
        });
        if (!finished) {
          if (req.kind === "call") dispatchedId = cliWriteId(req.op, req.params);
          conn.sendLine(JSON.stringify(req));
        }
      })
      .catch((error: unknown) => {
        finish({
          ok: false,
          error: { name: "host_unreachable", retryable: true, message: `cannot connect to local cove node (${this.#socketPath}): ${error instanceof Error ? error.message : String(error)}` },
        });
      });
    return pending.promise.finally(() => {
      timer.cancel();
      if (!connected) connection?.close();
    });
  }
}

function parseResponse(line: string): { readonly ok: true; readonly response: CliSocketResponse } | { readonly ok: false; readonly message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, message: "invalid JSON response from local node" };
  }
  const parsed = CliSocketResponseSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: `malformed response from local node: ${parsed.error.message}` };
  return { ok: true, response: parsed.data };
}
