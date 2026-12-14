// A product ("Atrium") hosting the bridge: it implements the I/O interfaces,
// calls the entry points, and delivers the adapter's hook configuration.
import claudeCode from "@agent-bridge/adapter-claude-code";
import { type AgentFs, Bridge, BridgeEngine, type Clients, type Store, type Terminals } from "@agent-bridge/bridge";

export interface AtriumIo {
  store: Store; // SQLite, Postgres, files… anything that keeps the storage rules
  fs: AgentFs; // reads the agent's files when the bridge asks
  terminals: Terminals; // the PTYs Atrium owns
  clients: Clients; // WebSocket connections
  now(): number; // Atrium's clock
  newId(): string; // Atrium's UUIDv7 generator: ABP never makes up random values
  push(title: string, body: string): void; // Atrium's own feature
}

export const HOOKS = { url: "http://localhost:7777/abp/hooks", token: "generated-at-install" };

export function startBridge(io: AtriumIo): Bridge {
  const engine = new BridgeEngine({
    server: { name: "Atrium", version: "1.0.0" },
    hook_token: HOOKS.token,
    hook_url: HOOKS.url, // agents the bridge launches get their hooks for that launch
    home: "/path/to/user",
    external_sessions: "observe", // sessions started outside Atrium are bridged read-only
    adapters: [claudeCode],
    ids: { session: io.newId },
  });
  const bridge = new Bridge(engine, { store: io.store, fs: io.fs, terminals: io.terminals, clients: io.clients, clock: { now: io.now } });

  // Atrium's own features listen to ABP's events instead of parsing hooks.
  bridge.onEvent((notice) => {
    if (notice.kind === "event" && notice.event.type === "turn_updated" && (notice.event as { turn: { status: string } }).turn.status !== "running") {
      io.push("Turn finished", notice.session);
    }
  });
  return bridge;
}

/** The global command hooks use the endpoint and session id from this launch. */
export function launchCommand(sessionId: string) {
  return claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "new", env: { ABP_HOOK_URL: HOOKS.url, ABP_HOOK_TOKEN: HOOKS.token }, cwd: "/path/to/repo" });
}

/** Wiring Atrium's I/O to the entry points. */
export async function onPtyStarted(bridge: Bridge, sessionId: string, agentVersion: string) {
  await bridge.openSession({
    id: sessionId,
    agent: "claude-code",
    source: "terminal",
    agent_version: agentVersion,
    terminal: { writable: true, cols: 120, rows: 40, local_view: true },
  });
  // pty.onData((bytes) => bridge.onTerminalOutput(sessionId, bytes));
  // window.onResize((cols, rows) => bridge.onTerminalViewResized(sessionId, cols, rows));
  // http.post("/abp/hooks", async (req) => bridge.onHookHttp({ headers: req.headers, body: req.body }));
  // ws.on("open" | "message" | "close", …) → bridge.onClientConnected / onClientBytes / onClientClosed
  // watcher.on("change", (path) => bridge.fileChanged(path));
  // setInterval(() => bridge.tick(), 500);
}
