// The host contract against the herdr-core adapter, connected to a fake hc server over in-memory byte
// streams. No real hc, no socket, no clock.
import { HerdrCoreTerminalHost } from "../../../src/node/terminal-hosts/herdr-core/adapter.js";
import { FakeClock, FakeScheduler } from "../helpers.js";
import { type TerminalHostDriver, terminalHostContract } from "./contract.js";
import { FakeByteTransport } from "./fake-bytes.js";
import { FakeHcServer } from "./fake-hc.js";

terminalHostContract("herdr-core adapter", async () => {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const transport = new FakeByteTransport();
  const server = new FakeHcServer(transport, { nowMs: () => clock.now() });
  const openHost = () => new HerdrCoreTerminalHost({ socketPath: server.path, dialer: transport, scheduler });
  let host = openHost();
  const driver: TerminalHostDriver = {
    get host() {
      return host;
    },
    recognizeEnv: (terminal) => ({ HC_TERMINAL_ID: terminal }),
    output: (terminal, bytes) => server.output(terminal, bytes),
    finish: (terminal, exitCode) => server.exit(terminal, exitCode ?? 0),
    lose: (terminal) => server.lose(terminal),
    resize: (terminal, cols, rows) => server.resize(terminal, cols, rows),
    size: (terminal) => {
      const record = server.terminal(terminal);
      return { cols: record.cols, rows: record.rows };
    },
    inputs: (terminal) => server.terminal(terminal).inputs,
    signals: (terminal) => server.terminal(terminal).signals,
    reopen: () => {
      host = openHost();
      return host;
    },
    dispose: () => {
      host.close();
      server.stop();
    },
  };
  return driver;
});
