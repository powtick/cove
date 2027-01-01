// The Cove plugin protocol: JSON-RPC 2.0, one message per line on standard input and output. Copy this file into a new
// plugin as it is; what the plugin does goes into server.ts. Write to standard error (console.error) for the log.

/** A format:file argument. Read only during preview or the tool call. Never persist or log the path. */
export interface ToolFile {
  name: string;
  size: number;
  type: string;
  path: string;
}

export interface Account {
  id: string;
  name: string;
}

export type ContentBlock =
  | { kind: "fields"; items: { label: string; value: string; before?: string; format?: "text" | "code" | "time" }[] }
  | { kind: "source"; label: string; text: string; from?: string; at?: string }
  | { kind: "text"; label?: string; text: string }
  | { kind: "list"; label?: string; items: { text: string; note?: string; format?: "text" | "code"; file?: ToolFile["path"] }[] };
export type Block = ContentBlock | { kind: "choice"; id: string; label: string; multi?: boolean; options: { id: string; label: string; detail?: string; recommended?: boolean }[] };
export interface Preview {
  title: string;
  verb: string;
  danger?: boolean;
  blocks: Block[];
}

export interface CoveEvent {
  /** The same for the same event, however often it is sent: Cove keeps it once. */
  id: string;
  /** Where to go on after this event; handed back to `listen` after a restart. */
  cursor?: string;
  /** When it happened, ISO 8601. */
  at: string;
  /** A `type` from the manifest. */
  type: string;
  source?: Account;
  key?: string;
  title: string;
  summary?: string;
  body?: string;
  /** Read-only presentation. Keep body as the fallback for older clients. */
  blocks?: ContentBlock[];
  link?: { label: string; url: string };
  actor?: Account & { me?: boolean; trusted?: boolean };
}

export type Step =
  | { kind: "form"; title?: string; fields: { key: string; label: string; type?: "text" | "password"; required?: boolean }[] }
  /** Without `paste`, Cove calls `next` right away: answer when the person is done. */
  | { kind: "page"; url: string; code?: string; paste?: string }
  | { kind: "qr"; content: string; hint?: string }
  | { kind: "done"; account: Account; secrets: Record<string, string> };

export interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
}

/** What Cove hands over on every start. */
export interface Context {
  key: string;
  account: Account | null;
  secrets: Record<string, string>;
  settings: Record<string, string | boolean | string[]>;
  /** A folder of its own that stays through updates and is in the hub's backups. An older hub names none. */
  data_dir?: string;
}

/** Who calls a tool, as far as Cove knows. */
export interface Caller {
  /** Set only for a confirmed invocation or a tool explicitly tried in the app. */
  approved?: boolean;
  /** The session, when an agent in one calls. */
  session?: string;
  /** The name of the device it runs on, or of the one a person calls from. */
  device?: string;
  /** The repository the session works in; the id is the same on every device where it has a remote address. */
  repo?: { id: string; name: string };
}

export interface Plugin {
  start?(context: Context): void | Promise<void>;
  /** Starts receiving after `cursor`; `null` the first time: from now on. */
  listen?(cursor: string | null): void | Promise<void>;
  /** The latest few events, shown once after signing in. Read only. */
  recent?(): CoveEvent[] | Promise<CoveEvent[]>;
  login?: { start(): Step | Promise<Step>; next(values: Record<string, string>): Step | Promise<Step>; cancel?(): void };
  options?(setting: string): { value: string; label: string }[] | Promise<{ value: string; label: string }[]>;
  /** A side-effect-free, complete plain-text description of one proposed call. */
  preview?(name: string, args: Record<string, unknown>): Preview | Promise<Preview>;
  tools?: Record<string, (args: Record<string, unknown>, caller: Caller) => ToolResult | string | Promise<ToolResult | string>>;
}

type Json = Record<string, unknown>;

let next = 1;
const waiting = new Map<number, (message: Json) => void>();

function send(message: Json): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function request(method: string, params: Json): Promise<void> {
  const id = next++;
  send({ id, method, params });
  return new Promise((resolve, reject) =>
    waiting.set(id, (reply) => {
      const error = reply.error as { message?: string } | undefined;
      if (error) reject(new Error(error.message ?? "refused"));
      else resolve();
    }),
  );
}

/** Hands over one event. Resolves once Cove has stored it: send the next one after that. */
export const emit = (event: CoveEvent): Promise<void> => request("event", { ...event });
/** New credentials, for example a refreshed token. */
export const updateSecrets = (secrets: Record<string, string>): Promise<void> => request("secrets/update", { secrets });
/** The service no longer accepts the credentials: Cove asks the person to sign in again. */
export const loginExpired = (): void => send({ method: "login/expired", params: {} });
/** The service cannot be reached, in one sentence; `null` when it works again. */
export const problem = (message: string | null): void => send({ method: "problem", params: { message } });

class Unsupported extends Error {}

async function handle(plugin: Plugin, method: string, params: Json): Promise<unknown> {
  const missing = () => new Unsupported(`no ${method}`);
  switch (method) {
    case "initialize":
      await plugin.start?.(params as unknown as Context);
      return {};
    case "ping":
      return {};
    case "events/start":
      if (!plugin.listen) throw missing();
      await plugin.listen(params.cursor as string | null);
      return {};
    case "events/recent":
      if (!plugin.recent) throw missing();
      return { events: await plugin.recent() };
    case "login/start":
      if (!plugin.login) throw missing();
      return plugin.login.start();
    case "login/next":
      if (!plugin.login) throw missing();
      return plugin.login.next((params.values ?? {}) as Record<string, string>);
    case "config/options":
      if (!plugin.options) throw missing();
      return { options: await plugin.options(params.key as string) };
    case "tools/preview":
      if (!plugin.preview) throw missing();
      return plugin.preview(params.name as string, (params.arguments ?? {}) as Record<string, unknown>);
    case "tools/call": {
      const tool = plugin.tools?.[params.name as string];
      if (!tool) throw missing();
      const result = await tool((params.arguments ?? {}) as Record<string, unknown>, (params.caller ?? {}) as Caller);
      return typeof result === "string" ? { content: [{ type: "text", text: result }] } : result;
    }
    default:
      throw missing();
  }
}

async function receive(plugin: Plugin, line: string): Promise<void> {
  const message = JSON.parse(line) as Json;
  if (typeof message.method !== "string") {
    const id = message.id as number;
    waiting.get(id)?.(message);
    waiting.delete(id);
    return;
  }
  if (message.method === "login/cancel") return plugin.login?.cancel?.();
  if (message.id === undefined) return;
  try {
    send({ id: message.id, result: await handle(plugin, message.method, (message.params ?? {}) as Json) });
  } catch (error) {
    send({ id: message.id, error: { code: error instanceof Unsupported ? -32601 : -32000, message: error instanceof Error ? error.message : String(error) } });
  }
}

/** Runs the plugin until Cove closes its input. */
export async function run(plugin: Plugin): Promise<never> {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of process.stdin) {
    const lines = (rest + decoder.decode(chunk as Uint8Array, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    // Not awaited: a slow tool must not hold up a ping.
    for (const line of lines) if (line.trim() !== "") receive(plugin, line).catch((error) => console.error(error));
  }
  process.exit(0);
}
