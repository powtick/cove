// The terminal host a single-machine suite runs against, with the hooks the suite drives it by: when a session's
// terminal starts, what was typed into it, its output and its exit.
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { HerdrCoreTerminalHost } from "../../../src/node/terminal-hosts/herdr-core/adapter.js";
import type { TerminalHost } from "../../../src/node/terminal-hosts/host.js";
import type { FakeClock, FakeScheduler } from "../../node/helpers.js";
import { FakeByteTransport } from "../../node/terminal-hosts/fake-bytes.js";
import { FakeHcServer } from "../../node/terminal-hosts/fake-hc.js";

export interface SingleMachineHost {
  readonly host: TerminalHost;
  reconnect(): TerminalHost;
  waitForStart(session: string): Promise<{ readonly terminal: string; readonly cwd: string | undefined; readonly sessionId: string | undefined }>;
  output(session: string, text: string): void;
  waitForInput(session: string, text: string): Promise<void>;
  exit(session: string): void;
  dispose(): void;
}

/** The herdr-core adapter over a fake hc server: one terminal host a single-machine suite can run against. */
export function fakeHerdrCoreHost(clock: FakeClock, scheduler: FakeScheduler): SingleMachineHost {
  const transport = new FakeByteTransport();
  const server = new FakeHcServer(transport, { nowMs: () => clock.now() });
  const connect = () => new HerdrCoreTerminalHost({ socketPath: server.path, dialer: transport, scheduler });
  const host = connect();
  const written = new Map<string, string>();
  const waiters = new Map<string, { match: string; resolve: () => void }[]>();
  const terminalOf = (session: string) => [...server.terminals.values()].find((terminal) => terminal.labels["cove.session"] === session);
  server.onInput((terminal, input) => {
    const session = terminal.labels["cove.session"];
    if (session === undefined) return;
    const text = (written.get(session) ?? "") + utf8Decode(input.bytes);
    written.set(session, text);
    const list = waiters.get(session) ?? [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const waiter = list[i];
      if (waiter?.match !== undefined && text.includes(waiter.match)) {
        list.splice(i, 1);
        waiter.resolve();
      }
    }
  });
  return {
    host,
    reconnect: connect,
    waitForStart(session) {
      const existing = terminalOf(session);
      if (existing !== undefined) return Promise.resolve({ terminal: existing.address, cwd: existing.cwd, sessionId: existing.env.ABP_SESSION_ID });
      return new Promise((resolve) => {
        const off = server.onRun((terminal) => {
          if (terminal.labels["cove.session"] !== session) return;
          off();
          resolve({ terminal: terminal.address, cwd: terminal.cwd, sessionId: terminal.env.ABP_SESSION_ID });
        });
      });
    },
    output(session, text) {
      const terminal = terminalOf(session);
      if (terminal === undefined) throw new Error(`no terminal for session ${session}`);
      server.output(terminal.address, utf8Encode(text));
    },
    waitForInput(session, text) {
      if ((written.get(session) ?? "").includes(text)) return Promise.resolve();
      return new Promise((resolve) => {
        const list = waiters.get(session) ?? [];
        list.push({ match: text, resolve });
        waiters.set(session, list);
      });
    },
    exit(session) {
      const terminal = terminalOf(session);
      if (terminal === undefined) return;
      server.exit(terminal.address, 0);
    },
    dispose() {
      host.close();
      server.stop();
    },
  };
}
