// Local CLI Unix socket server (`~/.cove/node/cli.sock`, mode 0600).
// Resolves session ids against this node’s running terminals before relaying CLI calls or hooks.
import { randomUUID } from "node:crypto";
import { basename, isAbsolute, resolve } from "node:path";
import type { AgentDefinition } from "@agent-bridge/adapter";
import { type InputPart, isJsonObject, type JsonValue, JsonValueSchema, METHODS } from "@agent-bridge/protocol";
import type { UnixLineConnection, UnixLineServer, UnixSocketTransport } from "../../platform/socket.js";
import { AGENT_HOOKS, agentHooks, hookRule } from "../../shared/agent-hooks.js";
import { HOOK_MAX_BODY_BYTES, MAX_ATTACHMENTS_PER_MESSAGE } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import { type CliHookReply, type CliHookRequest, type CliSocketRequest, CliSocketRequestSchema, type CliSocketResponse } from "../../shared/schemas/cli-socket.js";
import type { NodeError } from "../../shared/schemas/node.js";
import type { ControlLink } from "../hub-link/control.js";
import { ControlRequestError } from "../hub-link/control.js";
import { TopicHints } from "../topics/hint.js";

export interface CliSocketServerOptions {
  readonly socketPath: string;
  readonly adapters?: readonly AgentDefinition[];
  readonly transport: UnixSocketTransport;
  readonly resolveTerminalHook?: (hook: CliHookRequest) => Promise<string | undefined>;
  readonly sessionDirectory?: (session: string) => string | undefined;
  readonly cancelTransfer?: (transfer: string) => Promise<void>;
  readonly uploadFile?: (path: string, transfer?: string) => Promise<{ ok: true; part: InputPart } | { ok: false; error: NodeError }>;
  readonly receiveHook?: (session: string, body: string) => Promise<CliHookReply>;
  readonly sessionAgent?: (session: string) => string | undefined | Promise<string | undefined>;
  readonly control: Pick<ControlLink, "requestCliCall">;
  readonly log?: Logger;
}

export class CliSocketServer {
  readonly #socketPath: string;
  readonly #hooks: typeof AGENT_HOOKS;
  readonly #transport: UnixSocketTransport;
  readonly #resolveTerminalHook: CliSocketServerOptions["resolveTerminalHook"];
  readonly #sessionDirectory: CliSocketServerOptions["sessionDirectory"];
  readonly #cancelTransfer: CliSocketServerOptions["cancelTransfer"];
  readonly #uploadFile: CliSocketServerOptions["uploadFile"];
  readonly #receiveHook: CliSocketServerOptions["receiveHook"];
  readonly #sessionAgent: CliSocketServerOptions["sessionAgent"];
  readonly #control: Pick<ControlLink, "requestCliCall">;
  readonly #log: Logger;
  readonly #hints: TopicHints;
  readonly #hookTails = new Map<string, Promise<void>>();
  #server: UnixLineServer | undefined;

  constructor(options: CliSocketServerOptions) {
    this.#sessionDirectory = options.sessionDirectory;
    this.#cancelTransfer = options.cancelTransfer;
    this.#uploadFile = options.uploadFile;
    this.#socketPath = options.socketPath;
    this.#hooks = options.adapters ? agentHooks(options.adapters) : AGENT_HOOKS;
    this.#transport = options.transport;
    this.#resolveTerminalHook = options.resolveTerminalHook;
    this.#receiveHook = options.receiveHook;
    this.#sessionAgent = options.sessionAgent;
    this.#control = options.control;
    this.#hints = new TopicHints(options.control);
    this.#log = options.log ?? noopLogger;
  }

  get socketPath(): string {
    return this.#socketPath;
  }

  async start(): Promise<void> {
    if (this.#server) return;
    this.#server = await this.#transport.listen(this.#socketPath, (conn) => {
      conn.onLine((line) => {
        runDetached("cli_socket_request", this.#handleLine(conn, line));
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.#server) return;
    const srv = this.#server;
    this.#server = undefined;
    await srv.stop();
    await Promise.all(this.#hookTails.values());
  }

  async #handleLine(conn: UnixLineConnection, line: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.#send(conn, {
        id: "unknown",
        ok: false,
        error: { name: "invalid_params", retryable: false, message: "request is not valid JSON" },
      });
      return;
    }

    const parsed = CliSocketRequestSchema.safeParse(raw);
    if (!parsed.success) {
      this.#send(conn, {
        id: isJsonObject(raw) && typeof raw.id === "string" ? raw.id : "unknown",
        ok: false,
        error: { name: "invalid_params", retryable: false, message: parsed.error.message },
      });
      return;
    }

    if (parsed.data.kind !== "call") return this.#hook(conn, parsed.data);
    const response = await this.#dispatch(parsed.data);
    this.#send(conn, response);
  }

  async #dispatch(req: Extract<CliSocketRequest, { kind: "call" }>): Promise<CliSocketResponse> {
    try {
      return await this.#handleCall(req);
    } catch (error) {
      if (error instanceof ControlRequestError) {
        return { id: req.id, ok: false, error: error.nodeError };
      }
      this.#log.error("cli_socket_dispatch_failed", { kind: req.kind, code: errorCodeForLog(error, "cli_dispatch_failed") });
      return { id: req.id, ok: false, error: { name: "internal", retryable: false, message: "CLI forwarding failed" } };
    }
  }

  async #handleCall(req: Extract<CliSocketRequest, { kind: "call" }>): Promise<CliSocketResponse> {
    const session = req.session_id;
    const agent = session === undefined ? undefined : await this.#sessionAgent?.(session);
    if (session !== undefined && agent === undefined) {
      return { id: req.id, ok: false, error: { name: "invalid_credentials", retryable: false, message: "session is not running on this node" } };
    }
    let params = req.params;
    if (req.files) {
      const attached = await this.#attachFiles(req.op, params, req.files, session);
      if (!attached.ok) return { id: req.id, ok: false, error: attached.error };
      params = attached.params;
    }
    const launched = req.op === "session/create" ? params : launchTarget(req.op, params);
    if (isJsonObject(launched) && launched.agent === undefined) {
      if (agent === undefined) return { id: req.id, ok: false, error: { name: "invalid_params", retryable: false, message: "create requires --agent outside a recognized session" } };
      launched.agent = agent;
    }
    const result = await this.#control.requestCliCall({ identity: session === undefined ? { kind: "device" } : { kind: "session", session }, op: req.op, params });
    return { id: req.id, ok: true, result };
  }

  /** Local files, uploaded through the node: a prompt's go to its parts, a plugin's package is named by its `ref`. */
  async #attachFiles(op: string, params: JsonValue, files: readonly string[], session?: string): Promise<{ ok: true; params: JsonValue } | { ok: false; error: NodeError }> {
    if (op === "plugin/call_tool" && isJsonObject(params)) return this.#toolFiles(params, files, session);
    if (op === "plugin/preview") return this.#attachPackage(params, files);
    const prompt = METHODS["session/prompt"].params.safeParse(params);
    if (!isJsonObject(params)) return { ok: false, error: { name: "invalid_params" } };
    const forwarding = op === "plugin/forward";
    if (!forwarding && (op !== "session/prompt" || !prompt.success)) return { ok: false, error: { name: "invalid_params" } };
    if (!this.#uploadFile) return { ok: false, error: { name: "host_unreachable" } };
    const parts: InputPart[] = [];
    for (const file of files) {
      const uploaded = await this.#uploadFile(file);
      if (!uploaded.ok) return uploaded;
      parts.push(uploaded.part);
    }
    if (forwarding) return { ok: true, params: JsonValueSchema.parse({ ...params, files: parts }) };
    if (!prompt.success) return { ok: false, error: { name: "invalid_params" } };
    return {
      ok: true,
      params: JsonValueSchema.parse({ ...params, ...prompt.data, parts: [...prompt.data.parts, ...parts] }),
    };
  }

  async #toolFiles(params: JsonValue, files: readonly string[], session?: string): Promise<{ ok: true; params: JsonValue } | { ok: false; error: NodeError }> {
    if (!isJsonObject(params) || files.length > MAX_ATTACHMENTS_PER_MESSAGE) return { ok: false, error: { name: "invalid_params" } };
    if (!this.#uploadFile) return { ok: false, error: { name: "host_unreachable" } };
    const cwd = session && this.#sessionDirectory?.(session);
    const transfer = randomUUID();
    let complete = false;
    try {
      for (const file of files) {
        const path = isAbsolute(file) ? file : cwd && resolve(cwd, file);
        if (!path) return { ok: false, error: { name: "invalid_arguments", reason: "Use an absolute file path for " + basename(file) + "." } };
        const uploaded = await this.#uploadFile(path, transfer);
        if (!uploaded.ok) {
          const name = basename(file).replace(/\p{Cc}/gu, "_");
          const hint = uploaded.error.name === "attachment_too_large" ? "Choose a smaller file." : "Check the path and read permissions. Choose a regular file.";
          const reason = name + " (" + uploaded.error.name + "). " + hint;
          return { ok: false, error: { name: "invalid_arguments", reason, message: reason } };
        }
      }
      complete = true;
      return { ok: true, params: { ...params, transfer } };
    } finally {
      if (!complete) await this.#cancelTransfer?.(transfer).catch(() => this.#log.warn("plugin_upload_cancel_failed", {}));
    }
  }

  async #attachPackage(params: JsonValue, files: readonly string[]): Promise<{ ok: true; params: JsonValue } | { ok: false; error: NodeError }> {
    const [file, ...more] = files;
    if (file === undefined || more.length > 0 || !isJsonObject(params)) return { ok: false, error: { name: "invalid_params" } };
    if (!this.#uploadFile) return { ok: false, error: { name: "host_unreachable" } };
    const uploaded = await this.#uploadFile(file);
    if (!uploaded.ok) return uploaded;
    return "ref" in uploaded.part ? { ok: true, params: { ...params, package: uploaded.part.ref } } : { ok: false, error: { name: "internal" } };
  }

  // Reserve the turn before any asynchronous identity check. A held decision yields its
  // turn as soon as the bridge has seen it, so later observations can still resolve it.
  #hook(conn: UnixLineConnection, req: CliHookRequest): void {
    const reply = (response: CliSocketResponse) => this.#send(conn, response);
    const rule = Buffer.byteLength(req.body) <= HOOK_MAX_BODY_BYTES && hookRule(req.agent, req.body, this.#hooks);
    if (!rule) return reply({ id: req.id, ok: false, error: { name: "invalid_params", retryable: false, message: "invalid hook" } });
    const key = req.kind === "hook" ? "session:" + req.session_id : "terminal:" + req.terminal;
    const previous = this.#hookTails.get(key);
    const next = this.#processHook(req, rule.blocking, rule.event, previous, reply).finally(() => {
      if (this.#hookTails.get(key) === next) this.#hookTails.delete(key);
    });
    this.#hookTails.set(key, next);
    runDetached("cli_hook", next);
  }

  async #processHook(req: CliHookRequest, blocking: boolean, event: string, previous: Promise<void> | undefined, reply: (response: CliSocketResponse) => void): Promise<void> {
    const ack = { id: req.id, ok: true, result: { status: 200, body: "" } } as const;
    let replied = false;
    const failed = (error: unknown) => {
      this.#log.error("hook_dispatch_failed", { kind: req.kind, code: errorCodeForLog(error, "hook_failed") });
      if (!replied) reply({ id: req.id, ok: false, error: { name: "internal", retryable: false, message: "hook forwarding failed" } });
    };
    try {
      const session = req.kind === "hook" && (await this.#sessionAgent?.(req.session_id)) === req.agent ? req.session_id : await this.#resolveTerminalHook?.(req);
      if (!session) {
        if (req.kind === "terminal_hook") return reply(ack);
        return reply({ id: req.id, ok: false, error: { name: "invalid_credentials", retryable: false, message: "hook does not belong to a running local session" } });
      }
      if (!this.#receiveHook) return reply({ id: req.id, ok: false, error: { name: "host_unreachable", retryable: true, message: "hook receiver unavailable" } });
      if (!blocking) {
        replied = true;
        const acknowledged = async () => {
          const hint = req.kind === "hook" ? await this.#hints.forHook(session, event, req.body) : undefined;
          reply(hint ? { ...ack, result: { ...ack.result, topic_hint: hint } } : ack);
        };
        runDetached("hook_context", acknowledged(), failed);
      }
      await previous;
      const result = this.#receiveHook(session, req.body);
      if (!blocking) await result;
      else
        runDetached(
          "hook_decision",
          result.then((response) => reply({ id: req.id, ok: true, result: { status: response.status, body: response.body } })),
          (_, error) => failed(error),
        );
    } catch (error) {
      failed(error);
    } finally {
      // Even a rejected identity cannot let the next event overtake an earlier observation.
      await previous;
    }
  }

  #send(conn: UnixLineConnection, response: CliSocketResponse): void {
    conn.sendLine(JSON.stringify(response));
  }
}

/** The session a scheduled task will open, as `cove task create` and `edit` describe it. */
function launchTarget(op: string, params: JsonValue): JsonValue | undefined {
  if (!isJsonObject(params)) return undefined;
  if (op === "plugin/forward" && isJsonObject(params.target) && params.target.kind === "new_session") return params.target;
  const holder = op === "task/create" ? params : op === "task/update" ? params.changes : undefined;
  const action = isJsonObject(holder) ? holder.action : undefined;
  return isJsonObject(action) && action.kind === "create" ? action : undefined;
}
