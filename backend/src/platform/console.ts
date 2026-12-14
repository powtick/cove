// Terminal prompts are kept off stdout; secret input is not echoed, even when readline itself renders edits.
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

export function promptLine(label: string, hidden: boolean): Promise<string | undefined> {
  if (!process.stdin.isTTY) return Promise.resolve(undefined);
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stderr;
  const line = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  if (hidden) process.stderr.write(label);
  return new Promise((resolve) => {
    line.once("close", () => {
      if (hidden) process.stderr.write("\n");
      resolve(undefined);
    });
    line.once("SIGINT", () => line.close());
    line.question(hidden ? "" : label, (answer) => {
      resolve(answer);
      line.close();
    });
  });
}

export async function readStdinLine(maxBytes: number): Promise<string | undefined> {
  // A value piped on standard input; on an interactive terminal use the hidden prompt.
  if (process.stdin.isTTY) return undefined;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) return undefined;
    chunks.push(bytes);
  }
  const line = Buffer.concat(chunks, size)
    .toString("utf8")
    .replace(/\r?\n$/, "");
  return /[\r\n]/.test(line) ? undefined : line;
}
