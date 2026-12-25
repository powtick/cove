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
  /** The process ended and everything it wrote was read. */
  exit(code: number): void;
}

export interface ChildProcess {
  send(line: string): void;
  /** Closes its input: a well-behaved child ends by itself. */
  end(): void;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
}

/** Starts a child; throws when the program cannot be started at all. */
export type SpawnChild = (spec: ChildSpec, events: ChildEvents) => ChildProcess;

async function readLines(stream: ReadableStream<Uint8Array>, limit: number, take: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  let dropping = false;
  const cut = (text: string) => {
    if (!dropping) take(text.endsWith("\r") ? text.slice(0, -1) : text);
    dropping = false;
  };
  for await (const chunk of stream) {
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
  const read = Promise.allSettled([readLines(child.stdout, spec.maxLineBytes, events.line), readLines(child.stderr, spec.maxLineBytes, events.error)]);
  child.exited
    .then(async (code) => {
      await read;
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
