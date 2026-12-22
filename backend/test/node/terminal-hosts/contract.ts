// The tests every terminal host adapter passes (docs/architecture/terminals.md §2): start, list by label,
// attach (first screen then live output), automatic input, resize, end, events, recognize, and reattach
// after the node's host instance goes away. Driven through a fake program, never a real terminal manager.
import { describe, expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import type { TerminalHost, TerminalHostEvent } from "../../../src/node/terminal-hosts/host.js";

export interface TerminalHostDriver {
  readonly host: TerminalHost;
  /** The environment a program inside `terminal` has. */
  recognizeEnv(terminal: string): Readonly<Record<string, string>>;
  output(terminal: string, bytes: Uint8Array): void;
  finish(terminal: string, exitCode?: number): void;
  lose(terminal: string): void;
  resize(terminal: string, cols: number, rows: number): void;
  size(terminal: string): { readonly cols: number; readonly rows: number };
  inputs(terminal: string): readonly { readonly bytes: Uint8Array; readonly automatic: boolean }[];
  signals(terminal: string): readonly string[];
  /** A fresh host over the same terminals (the node restarted; the manager kept the programs). */
  reopen(): TerminalHost;
  dispose(): Promise<void> | void;
}

/** Records events and lets a test wait for one that matches. */
function eventLog(host: TerminalHost): { readonly events: TerminalHostEvent[]; waitFor(match: (event: TerminalHostEvent) => boolean): Promise<TerminalHostEvent> } {
  const events: TerminalHostEvent[] = [];
  const waiters: { match: (event: TerminalHostEvent) => boolean; resolve: (event: TerminalHostEvent) => void }[] = [];
  host.onEvent((event) => {
    events.push(event);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter?.match(event)) {
        waiters.splice(i, 1);
        waiter.resolve(event);
      }
    }
  });
  return {
    events,
    waitFor(match) {
      const existing = events.find(match);
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        waiters.push({ match, resolve });
      });
    },
  };
}

function outputLog(): { readonly text: string; append(bytes: Uint8Array): void } {
  let text = "";
  return {
    get text() {
      return text;
    },
    append(bytes) {
      text += utf8Decode(bytes);
    },
  };
}

const SESSION_LABELS = { "cove.session": "session-1" };

export function terminalHostContract(name: string, create: () => Promise<TerminalHostDriver>): void {
  describe(`terminal host contract: ${name}`, () => {
    test("declares its capabilities", async () => {
      const driver = await create();
      try {
        expect(["all", "partial", "none"]).toContain(driver.host.capabilities.queryAnswers);
        expect(typeof driver.host.capabilities.writesStartupEnv).toBe("boolean");
        expect(typeof driver.host.capabilities.survivesNodeRestart).toBe("boolean");
        expect(typeof driver.host.capabilities.survivesHostRestart).toBe("boolean");
        expect(typeof driver.host.capabilities.firstScreen).toBe("boolean");
      } finally {
        await driver.dispose();
      }
    });

    test("starts a program and finds it by label", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({
          command: ["echo-agent", "--flag"],
          cwd: "/work",
          env: { FIXTURE: "1" },
          labels: SESSION_LABELS,
          cols: 100,
          rows: 30,
        });
        expect(started.state).toBe("live");
        expect(started.cols).toBe(100);
        expect(started.rows).toBe(30);
        const found = await driver.host.list({ labels: SESSION_LABELS });
        const record = found.find((item) => item.terminal === started.terminal);
        expect(record).toBeDefined();
        expect(record?.labels["cove.session"]).toBe(SESSION_LABELS["cove.session"]);
        expect(await driver.host.list({ labels: { "cove.session": "another-session" } })).toHaveLength(0);
      } finally {
        await driver.dispose();
      }
    });

    test("attach gives the screen so far and then live output", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        driver.output(started.terminal, utf8Encode("before\r\n"));
        const seen = outputLog();
        const first = Promise.withResolvers<void>();
        const next = Promise.withResolvers<void>();
        const attachment = await driver.host.attach(
          started.terminal,
          { cols: 80, rows: 24 },
          {
            onOutput: (bytes) => {
              seen.append(bytes);
              if (seen.text.includes("before")) first.resolve();
              if (seen.text.includes("after")) next.resolve();
            },
            onClosed: () => undefined,
          },
        );
        await first.promise;
        driver.output(started.terminal, utf8Encode("after\r\n"));
        await next.promise;
        expect(seen.text).toContain("before");
        expect(seen.text).toContain("after");
        attachment.close();
      } finally {
        await driver.dispose();
      }
    });

    test("writes input as automatic: it is not a person typing", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        const attachment = await driver.host.attach(started.terminal, { cols: 80, rows: 24 }, { onOutput: () => undefined, onClosed: () => undefined });
        attachment.write(utf8Encode("typed by cove"));
        const inputs = driver.inputs(started.terminal);
        expect(inputs).toHaveLength(1);
        expect(utf8Decode(inputs[0]?.bytes ?? new Uint8Array())).toBe("typed by cove");
        expect(inputs[0]?.automatic).toBe(true);
        attachment.close();
      } finally {
        await driver.dispose();
      }
    });

    test("resizes the terminal, and reports a size change made elsewhere", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        const log = eventLog(driver.host);
        const attachment = await driver.host.attach(started.terminal, { cols: 80, rows: 24 }, { onOutput: () => undefined, onClosed: () => undefined });
        attachment.resize(120, 40);
        expect(driver.size(started.terminal)).toEqual({ cols: 120, rows: 40 });
        driver.resize(started.terminal, 90, 20);
        const event = await log.waitFor((item) => item.type === "resize" && item.terminal === started.terminal && item.cols === 90);
        expect(event.type).toBe("resize");
        expect(driver.size(started.terminal)).toEqual({ cols: 90, rows: 20 });
        attachment.close();
      } finally {
        await driver.dispose();
      }
    });

    test("ends with hangup, terminate, then kill, and reports the result", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        const log = eventLog(driver.host);
        const exited = log.waitFor((event) => event.type === "exit" && event.terminal === started.terminal);
        const result = await driver.host.end(started.terminal);
        expect(result.signal === undefined || result.signal === "SIGKILL").toBe(true);
        expect(driver.signals(started.terminal)).toEqual(["SIGHUP", "SIGTERM", "SIGKILL"]);
        await exited;
        const all = await driver.host.list({ labels: SESSION_LABELS, all: true });
        expect(all.find((item) => item.terminal === started.terminal)?.state).toBe("finished");
      } finally {
        await driver.dispose();
      }
    });

    test("a finished terminal can be read until it is removed, but not attached", async () => {
      const driver = await create();
      try {
        const { terminal } = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        driver.output(terminal, utf8Encode("npm was not found"));
        driver.finish(terminal, 127);
        await expect(driver.host.attach(terminal, { cols: 80, rows: 24 }, { onOutput: () => undefined, onClosed: () => undefined })).rejects.toMatchObject({ kind: "finished" });
        expect(await driver.host.read(terminal, 10)).toContain("npm was not found");
        await driver.host.removeFinished(terminal);
        await expect(driver.host.read(terminal, 10)).rejects.toThrow();
      } finally {
        await driver.dispose();
      }
    });

    test("removes only finished terminals and tolerates a terminal already removed", async () => {
      const driver = await create();
      try {
        const { terminal } = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        await expect(driver.host.removeFinished(terminal)).rejects.toThrow();
        expect(await driver.host.list()).toMatchObject([{ terminal, state: "live" }]);
        driver.finish(terminal);
        await driver.host.removeFinished(terminal);
        expect(await driver.host.list({ all: true })).toEqual([]);
        await driver.host.removeFinished(terminal);
      } finally {
        await driver.dispose();
      }
    });

    test("reports exits and losses as events", async () => {
      const driver = await create();
      try {
        const first = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        const second = await driver.host.start({ command: ["echo-agent"], labels: { "cove.session": "session-2" }, env: {}, cols: 80, rows: 24 });
        const log = eventLog(driver.host);
        const exit = log.waitFor((event) => event.type === "exit" && event.terminal === first.terminal);
        const lost = log.waitFor((event) => event.type === "lost" && event.terminal === second.terminal);
        driver.finish(first.terminal, 0);
        driver.lose(second.terminal);
        expect((await exit).type).toBe("exit");
        expect((await lost).type).toBe("lost");
      } finally {
        await driver.dispose();
      }
    });

    test("recognizes a program's own terminal from its environment, and nothing else", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        expect(driver.host.recognize(driver.recognizeEnv(started.terminal))).toBe(started.terminal);
        expect(driver.host.recognize({})).toBeUndefined();
      } finally {
        await driver.dispose();
      }
    });

    test("reattaches a program that survived the node's host instance going away", async () => {
      const driver = await create();
      try {
        const started = await driver.host.start({ command: ["echo-agent"], labels: SESSION_LABELS, env: {}, cols: 80, rows: 24 });
        driver.output(started.terminal, utf8Encode("survived\r\n"));
        const firstAttachment = await driver.host.attach(started.terminal, { cols: 80, rows: 24 }, { onOutput: () => undefined, onClosed: () => undefined });
        firstAttachment.close();
        driver.host.close();

        const reopened = driver.reopen();
        try {
          const found = (await reopened.list({ labels: SESSION_LABELS })).find((item) => item.terminal === started.terminal);
          expect(found?.state).toBe("live");
          const seen = outputLog();
          const screen = Promise.withResolvers<void>();
          const live = Promise.withResolvers<void>();
          const attachment = await reopened.attach(
            started.terminal,
            { cols: 80, rows: 24 },
            {
              onOutput: (bytes) => {
                seen.append(bytes);
                if (seen.text.includes("survived")) screen.resolve();
                if (seen.text.includes("still here")) live.resolve();
              },
              onClosed: () => undefined,
            },
          );
          await screen.promise;
          driver.output(started.terminal, utf8Encode("still here\r\n"));
          await live.promise;
          attachment.write(utf8Encode("after restart"));
          expect(utf8Decode(driver.inputs(started.terminal).at(-1)?.bytes ?? new Uint8Array())).toBe("after restart");
          attachment.close();
        } finally {
          reopened.close();
        }
      } finally {
        await driver.dispose();
      }
    });
  });
}
