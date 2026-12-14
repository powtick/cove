// The host contract against the in-memory fake host: proves the suite itself, and gives node tests a
// terminal manager stand-in that behaves like the interface says.

import { type TerminalHostDriver, terminalHostContract } from "./contract.js";
import { FAKE_TERMINAL_ENV, FakeTerminalDaemon, FakeTerminalHost } from "./fake-host.js";

terminalHostContract("fake in-memory host", async () => {
  const daemon = new FakeTerminalDaemon();
  const host = new FakeTerminalHost(daemon);
  const driver: TerminalHostDriver = {
    host,
    recognizeEnv: (terminal) => ({ [FAKE_TERMINAL_ENV]: terminal }),
    output: (terminal, bytes) => daemon.output(terminal, bytes),
    finish: (terminal, exitCode) => daemon.exit(terminal, exitCode ?? 0),
    lose: (terminal) => daemon.lose(terminal),
    resize: (terminal, cols, rows) => daemon.resize(terminal, cols, rows),
    size: (terminal) => {
      const record = daemon.terminal(terminal);
      return { cols: record.cols, rows: record.rows };
    },
    inputs: (terminal) => daemon.terminal(terminal).inputs,
    signals: (terminal) => daemon.terminal(terminal).signals,
    reopen: () => new FakeTerminalHost(daemon),
    dispose: () => {
      host.close();
    },
  };
  return driver;
});
