// The agent's files as the bridge sees them while recording: every path the
// bridge names is a scrubbed path, mapped back to the real one; every file
// is served as a scrubbed view made of complete lines only, so offsets and
// sizes are those of the scrubbed bytes and stay consistent as the file
// grows. Record files are append-only; a file that shrinks or changes its
// identity starts a new view.
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";

import type { AgentFs } from "@agent-bridge/bridge";

import { binary, fromLatin1, latin1, type Scrubber } from "./scrub.js";

/** Rewrites one complete line (without its newline) before it is scrubbed; for example to drop huge prompt blobs. */
export type LineTransform = (line: string) => string;

class View {
  /** Real bytes turned into the view (complete lines). */
  consumed = 0;
  fileId = "";
  out = new Uint8Array(0);
  length = 0;

  append(bytes: Uint8Array): void {
    if (this.length + bytes.length > this.out.length) {
      const grown = new Uint8Array(Math.max(this.out.length * 2, this.length + bytes.length, 4096));
      grown.set(this.out.subarray(0, this.length));
      this.out = grown;
    }
    this.out.set(bytes, this.length);
    this.length += bytes.length;
  }
}

export class ScrubbedFiles {
  readonly #views = new Map<string, View>();

  constructor(
    private readonly scrubber: Scrubber,
    private readonly transform: LineTransform = (l) => l,
  ) {}

  /** The real path for a path the bridge named. */
  real(path: string): string {
    return this.scrubber.unscrubText(path);
  }

  #refresh(real: string): View | undefined {
    let fd: number;
    try {
      fd = openSync(real, "r");
    } catch {
      return undefined;
    }
    try {
      const st = fstatSync(fd);
      const id = `${st.dev}:${st.ino}`;
      let view = this.#views.get(real);
      if (!view || view.fileId !== id || st.size < view.consumed) {
        view = new View();
        view.fileId = id;
        this.#views.set(real, view);
      }
      if (st.size > view.consumed) {
        const chunk = new Uint8Array(st.size - view.consumed);
        const n = readSync(fd, chunk, 0, chunk.length, view.consumed);
        const got = chunk.subarray(0, n);
        const end = got.lastIndexOf(0x0a);
        if (end >= 0) {
          const lines = latin1(got.subarray(0, end)).split("\n");
          let text = "";
          for (const line of lines) {
            const utf8 = line === "" ? "" : this.#line(line);
            text += `${utf8}\n`;
          }
          view.append(fromLatin1(text));
          view.consumed += end + 1;
        }
      }
      return view;
    } finally {
      closeSync(fd);
    }
  }

  /** One line, as a binary string, transformed and scrubbed. */
  #line(line: string): string {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(fromLatin1(line));
    } catch {
      return this.scrubber.binary(line);
    }
    return this.scrubber.binary(binary(this.transform(text)));
  }

  /** The {@link AgentFs} the bridge reads through. */
  fs(): AgentFs {
    return {
      read: async (path, offset, length) => {
        const real = this.real(path);
        const view = this.#refresh(real);
        return view ? view.out.slice(offset, Math.min(view.length, offset + length)) : undefined;
      },
      stat: async (path) => {
        const real = this.real(path);
        const view = this.#refresh(real);
        return view ? { size: view.length, file_id: view.fileId } : undefined;
      },
      list: async (dir) => {
        try {
          return readdirSync(this.real(dir)).map((name) => this.scrubber.text(name));
        } catch {
          return undefined;
        }
      },
      write: () => Promise.reject(new Error("the recorder never writes agent files")),
    };
  }

  /** Size of a real file (for change detection), or -1. */
  static size(real: string): number {
    try {
      return statSync(real).size;
    } catch {
      return -1;
    }
  }
}
