// The import benchmark: a bridge with the echo adapter imports a synthetic
// history (`bridge.import@1`), a client lists it page by page, then opens a
// few of the sessions and pages back through them. The history is generated
// as it is read, so a large one costs no disk and little memory: every line
// has the same width, and a read at any offset makes only the lines it spans.
import echo from "@agent-bridge/adapter-echo";
import { type AgentFs, Bridge, BridgeEngine, type Store } from "@agent-bridge/bridge";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { type Command, type JsonValue, type SessionSnapshot, type SessionSummary, utf8Encode, uuidV7 } from "@agent-bridge/protocol";

/** Bytes per line of a synthetic record file, the newline included. */
export const LINE_BYTES = 192;

export interface ImportBenchOptions {
  /** Session files in the history. */
  readonly sessions: number;
  /** Lines per file after its header: one turn each. */
  readonly lines: number;
  /** The store the bridge writes to. */
  readonly store: () => Store;
  /** Sessions per `sessions/list` page (default 50). */
  readonly pageLimit?: number;
  /** How many imported sessions to open and page back through (default 1). */
  readonly open?: number;
  /** Turns per history page (default 50). */
  readonly historyTurns?: number;
  /** Also open one more session with the client subscribed while it is decoded (default true). */
  readonly watch?: boolean;
  /** The peak of the process's resident memory so far, when the caller can tell it (bytes). */
  readonly memory?: () => number;
  /** What the heap holds after a full collection, when the caller can tell it (bytes). */
  readonly heap?: () => number;
  readonly log?: (line: string) => void;
}

export interface ImportBenchResult {
  readonly import: { readonly ms: number; readonly imported: number; readonly skipped: number; readonly reads: number; readonly bytesRead: number };
  readonly list: { readonly firstPageMs: number; readonly allPagesMs: number; readonly pages: number; readonly sessions: number };
  readonly open: {
    readonly ms: number;
    readonly subscribeMs: number;
    readonly watchedMs: number;
    readonly watchedClientMs: number;
    readonly turns: number;
    readonly reads: number;
    readonly bytesRead: number;
    readonly historyMs: number;
    readonly historyPages: number;
    readonly pagedTurns: number;
  };
  readonly memory?: { readonly afterImport: number; readonly afterDecode: number; readonly afterOpen: number };
  readonly heap?: { readonly afterImport: number; readonly afterDecode: number; readonly afterOpen: number };
}

const HOME = "/path/to/user";
const DIR = `${HOME}/.echo/sessions`;
const native = (n: number) => `bench-${String(n).padStart(6, "0")}`;

/** Line `i` of session `n`'s file: the header, then one finished turn per line. */
function line(n: number, i: number): string {
  const json =
    i === 0
      ? JSON.stringify({ type: "session", id: native(n), cwd: "/path/to/repo", created_at: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString() })
      : JSON.stringify({ type: "history", turns: [{ prompt: `question ${i} of ${n}`, reply: `answer ${i} of session ${n}: ${"lorem ipsum ".repeat(4)}`.trim() }] });
  if (json.length >= LINE_BYTES) throw new Error(`a synthetic line is longer than ${LINE_BYTES} bytes`);
  return `${json}${" ".repeat(LINE_BYTES - 1 - json.length)}\n`;
}

/** The synthetic history as the product's file access: a directory of session files, generated as read. */
export function syntheticHistory(sessions: number, lines: number) {
  const counters = { reads: 0, bytes: 0 };
  const size = (lines + 1) * LINE_BYTES;
  const fileOf = (path: string): number | undefined => {
    const m = /^.*\/bench-(\d+)\.jsonl$/.exec(path);
    const n = m ? Number(m[1]) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= sessions && path.startsWith(`${DIR}/`) ? n : undefined;
  };
  const fs: AgentFs = {
    async read(path, offset, length) {
      const n = fileOf(path);
      if (n === undefined) return undefined;
      counters.reads++;
      const end = Math.min(size, offset + length);
      if (offset >= end) return new Uint8Array();
      const first = Math.floor(offset / LINE_BYTES);
      const last = Math.floor((end - 1) / LINE_BYTES);
      let text = "";
      for (let i = first; i <= last; i++) text += line(n, i);
      const bytes = utf8Encode(text).subarray(offset - first * LINE_BYTES, end - first * LINE_BYTES);
      counters.bytes += bytes.length;
      return bytes;
    },
    async stat(path) {
      return fileOf(path) === undefined ? undefined : { size, file_id: path };
    },
    async list(path) {
      if (path.replace(/\/+$/, "") !== DIR) return undefined;
      return Array.from({ length: sessions }, (_, i) => `${native(i + 1)}.jsonl`);
    },
    async write() {
      throw new Error("the benchmark writes no agent files");
    },
  };
  return { fs, counters };
}

/** A bridge and one client in this process, answered through the driver. */
async function harness(store: Store, fs: AgentFs) {
  let now = Date.UTC(2026, 6, 1);
  let ids = 0;
  const engine = new BridgeEngine({
    server: { name: "bench" },
    hook_token: "bench-token",
    home: HOME,
    adapters: [echo],
    import: { agents: ["echo"] },
    transcript_poll_ms: 0,
    ids: {
      session: () =>
        uuidV7(
          now,
          Uint8Array.from({ length: 10 }, (_, i) => (++ids * 31 + i) & 0xff),
        ),
    },
  });
  const client = new ClientEngine({ requestTimeoutMs: 1 << 30 });
  const answers = new Map<number | string, { ok: boolean; value?: JsonValue; error?: unknown }>();
  /** Time the client engine spent on what the bridge sent it. */
  const clientTime = { ms: 0 };
  let bridge: Bridge;
  const take = (outputs: readonly ClientOutput[]) => {
    for (const o of outputs) {
      if (o.type === "send") void bridge.onClientBytes("bench", o.bytes);
      if (o.type === "response") answers.set(o.request, o.outcome.ok ? { ok: true, value: o.outcome.value } : { ok: false, error: o.outcome.error });
    }
  };
  bridge = new Bridge(engine, {
    store,
    fs,
    // A second connection, "loader", opens sessions without a client behind it: what it is sent is dropped.
    clients: {
      send: (conn, bytes) => {
        if (conn !== "bench") return;
        const start = performance.now();
        const outputs = client.onBytes(bytes);
        clientTime.ms += performance.now() - start;
        take(outputs);
      },
      close: () => undefined,
    },
    clock: { now: () => (now += 1) },
  });
  await bridge.onClientConnected("bench");
  take(client.initialize({ name: "bench" }));
  const loader = new ClientEngine();
  await bridge.onClientConnected("loader");
  for (const o of loader.initialize({ name: "loader" })) if (o.type === "send") await bridge.onClientBytes("loader", o.bytes);
  await bridge.idle();
  /** Has the bridge open a session (read its file, decode and store it) with nobody watching. */
  const load = async (session: string) => {
    for (const o of loader.command({ method: "session/subscribe", params: { session, tail_turns: 0 } })) if (o.type === "send") await bridge.onClientBytes("loader", o.bytes);
    await bridge.idle();
  };
  const call = async (command: Command): Promise<JsonValue> => {
    const [out] = client.command(command);
    if (out?.type !== "send" || out.request === undefined) throw new Error("no request");
    take([out]);
    await bridge.idle();
    const answer = answers.get(out.request);
    if (!answer?.ok) throw new Error(`${command.method} failed: ${JSON.stringify(answer?.error)}`);
    return answer.value!;
  };
  return { bridge, client, call, load, clientTime };
}

const ms = (start: number) => Math.round((performance.now() - start) * 10) / 10;

/** Runs the benchmark once. */
export async function runImportBench(options: ImportBenchOptions): Promise<ImportBenchResult> {
  const log = options.log ?? (() => undefined);
  const history = syntheticHistory(options.sessions, options.lines);
  const { client, call, load, clientTime } = await harness(options.store(), history.fs);

  let start = performance.now();
  const imported = (await call({ method: "sessions/import", params: { limit: Math.min(10_000, options.sessions) } })) as { imported: number; skipped: number };
  const importResult = { ms: ms(start), ...imported, reads: history.counters.reads, bytesRead: history.counters.bytes };
  log(`import: ${importResult.imported} sessions in ${importResult.ms} ms (${importResult.reads} reads, ${(importResult.bytesRead / 1e6).toFixed(1)} MB read)`);
  const afterImport = options.memory?.();
  const heapAfterImport = options.heap?.();

  start = performance.now();
  const limit = options.pageLimit ?? 50;
  let page = (await call({ method: "sessions/list", params: { limit, archived: "all" } })) as { sessions: SessionSummary[]; next?: string };
  const firstPageMs = ms(start);
  const listed: SessionSummary[] = [...page.sessions];
  let pages = 1;
  while (page.next !== undefined) {
    page = (await call({ method: "sessions/list", params: { limit, archived: "all", before: page.next } })) as { sessions: SessionSummary[]; next?: string };
    listed.push(...page.sessions);
    pages++;
  }
  const list = { firstPageMs, allPagesMs: ms(start), pages, sessions: new Set(listed.map((s) => s.id)).size };
  log(`list: first page ${list.firstPageMs} ms; ${list.pages} pages, ${list.sessions} sessions in ${list.allPagesMs} ms`);

  const readsBefore = history.counters.reads;
  const bytesBefore = history.counters.bytes;
  const toOpen = listed.slice(0, options.open ?? 1);
  start = performance.now();
  for (const s of toOpen) await load(s.id);
  const openMs = ms(start);
  const afterDecode = options.memory?.();
  const heapAfterDecode = options.heap?.();
  start = performance.now();
  let turns = 0;
  const opened: SessionSnapshot[] = [];
  for (const s of toOpen) {
    await call({ method: "session/subscribe", params: { session: s.id, tail_turns: options.historyTurns ?? 50 } });
    const snapshot = client.session(s.id)!;
    opened.push(snapshot);
    turns += snapshot.turns.length;
  }
  const subscribeMs = ms(start);
  start = performance.now();
  let historyPages = 0;
  let pagedTurns = 0;
  for (const snapshot of opened) {
    let before = (snapshot as { before?: string }).before;
    while (before !== undefined) {
      const result = (await call({ method: "session/history", params: { session: snapshot.session.id, epoch: snapshot.cursor.epoch, before, turns: options.historyTurns ?? 50 } })) as {
        turns: unknown[];
        before?: string;
      };
      historyPages++;
      pagedTurns += result.turns.length;
      before = result.before;
    }
  }
  const historyMs = ms(start);
  // One more session, opened with the client subscribed: it gets every event of the decoding live.
  let watchedMs = 0;
  let watchedClientMs = 0;
  const watched = listed[toOpen.length];
  if (watched && options.watch !== false) {
    const before = clientTime.ms;
    start = performance.now();
    await call({ method: "session/subscribe", params: { session: watched.id, tail_turns: 0 } });
    watchedMs = ms(start);
    watchedClientMs = Math.round((clientTime.ms - before) * 10) / 10;
  }
  const open = {
    ms: openMs,
    subscribeMs,
    turns,
    reads: history.counters.reads - readsBefore,
    bytesRead: history.counters.bytes - bytesBefore,
    historyMs,
    historyPages,
    pagedTurns,
    watchedMs,
    watchedClientMs,
  };
  log(
    `open: ${opened.length} session(s) read and decoded in ${open.ms} ms (${open.reads} reads, ${(open.bytesRead / 1e6).toFixed(1)} MB); snapshot of ${turns} turns in ${open.subscribeMs} ms; history: ${open.historyPages} pages, ${open.pagedTurns} turns in ${open.historyMs} ms`,
  );
  if (watched && options.watch !== false) log(`watched: one more session opened with the client subscribed in ${watchedMs} ms, ${watchedClientMs} ms of it in the client engine`);
  const afterOpen = options.memory?.();
  const heapAfterOpen = options.heap?.();

  return {
    import: importResult,
    list,
    open,
    ...(afterImport === undefined || afterOpen === undefined || afterDecode === undefined ? {} : { memory: { afterImport, afterDecode, afterOpen } }),
    ...(heapAfterImport === undefined || heapAfterDecode === undefined || heapAfterOpen === undefined
      ? {}
      : { heap: { afterImport: heapAfterImport, afterDecode: heapAfterDecode, afterOpen: heapAfterOpen } }),
  };
}
