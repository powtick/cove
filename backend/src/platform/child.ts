// A long-lived child process that is talked to in lines over its standard input and output.
import { type FileSink, type Subprocess, spawn } from "bun";

export interface ChildSpec {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** The whole environment: nothing is inherited. */
  readonly env: Readonly<Record<string, string>>;
  /** A longer line on its output is dropped. */
  readonly maxLineBytes: number;
}

export interface ChildEvents {
  line(line: string): void;
  /** What it writes to standard error, by line. */
  error(line: string): void;
  /** The process ended and what it wrote was read. */
  exit(code: number): void;
}

export interface ChildProcess {
  send(line: string): void;
  /** Closes its input: a well-behaved child ends by itself. */
  end(): void;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
}

/** A process the child started may hold its output open; what the child itself wrote is there long before. */
const DRAIN_MS = 500;

/** Starts a child; throws when the program cannot be started at all. */
export type SpawnChild = (spec: ChildSpec, events: ChildEvents) => ChildProcess;

interface Output {
  read(): Promise<{ readonly value?: Uint8Array | undefined; readonly done: boolean }>;
  cancel(): Promise<void>;
}

async function readLines(output: Output, limit: number, take: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  let dropping = false;
  const cut = (text: string) => {
    if (!dropping) take(text.endsWith("\r") ? text.slice(0, -1) : text);
    dropping = false;
  };
  for (;;) {
    const { value: chunk, done } = await output.read();
    if (done) break;
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) cut(part);
    if (rest.length > limit) {
      rest = "";
      dropping = true;
    }
  }
  if (rest !== "") cut(rest);
}

export const spawnChild: SpawnChild = (spec, events) => {
  const child: Subprocess<"pipe", "pipe", "pipe"> = spawn([spec.program, ...spec.args], { cwd: spec.cwd, env: { ...spec.env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const input: FileSink = child.stdin;
  const outputs: readonly [Output, Output] = [child.stdout.getReader(), child.stderr.getReader()];
  const read = Promise.allSettled([readLines(outputs[0], spec.maxLineBytes, events.line), readLines(outputs[1], spec.maxLineBytes, events.error)]);
  child.exited
    .then(async (code) => {
      const enough = setTimeout(() => {
        for (const output of outputs) output.cancel().catch(() => undefined);
      }, DRAIN_MS);
      await read;
      clearTimeout(enough);
      events.exit(code);
    })
    .catch(() => events.exit(-1));
  const quietly = (work: () => unknown) => {
    try {
      // A child that has just ended closes its pipe first; its `exit` tells the rest.
      Promise.resolve(work()).catch(() => undefined);
    } catch {
      // Same: the pipe is closed.
    }
  };
  return {
    send: (line) =>
      quietly(() => {
        input.write(`${line}\n`);
        return input.flush();
      }),
    end: () => quietly(() => input.end()),
    kill: (signal) => child.kill(signal),
  };
};
