import { FILE_LIMITS } from "@design/fixtures/file-kinds.js";

/*
 * What one document pulls in by itself (design/files.md §7): an HTML page's pictures, scripts and style sheets, a Markdown
 * document's pictures. Each file is read once however often it is named, a read that fails is only that file
 * missing, and the whole document stays within the shared limits (`FILE_LIMITS`): a count, a size per file and a
 * total, all in raw bytes. What doesn't fit stays out and the page says so (`skipped`).
 */

/**
 * Reads a file the document names, by its URL as written: a style sheet or script as text, a picture as a `data:` URL; null
 * when it is not there, is out of reach or (an attachment) there is no folder to look in.
 */
export type Neighbor = (url: string, as: "text" | "picture") => Promise<string | null>;

/** The bytes a read stands for: a `data:` URL's decoded payload, or the text's UTF-8. */
export function rawBytes(data: string, as: "text" | "picture" = "picture"): number {
  if (as === "text") return new TextEncoder().encode(data).length;
  const match = /^data:[^,]*?(;base64)?,/i.exec(data);
  if (!match) return new TextEncoder().encode(data).length;
  const body = data.slice(match[0].length);
  if (!match[1]) return body.length;
  const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return Math.floor((body.length * 3) / 4) - padding;
}

export class Resources {
  readonly #read: Neighbor;
  readonly #max: number;
  readonly #seen = new Map<string, Promise<string | null>>();
  #count = 0;
  #bytes = 0;
  /** Something was left out for the limits. */
  skipped = false;

  constructor(read: Neighbor, max: number) {
    this.#read = read;
    this.#max = max;
  }

  get(url: string, as: "text" | "picture"): Promise<string | null> {
    const key = `${as}\0${url}`;
    let got = this.#seen.get(key);
    if (!got) {
      got = this.#fetch(url, as);
      this.#seen.set(key, got);
    }
    return got;
  }

  async #fetch(url: string, as: "text" | "picture"): Promise<string | null> {
    if (this.#count >= this.#max) {
      this.skipped = true;
      return null;
    }
    this.#count += 1;
    let data: string | null;
    try {
      data = await this.#read(url, as);
    } catch {
      return null;
    }
    if (data === null) return null;
    const size = rawBytes(data, as);
    // Checked and added with no wait in between, so reads finishing together never pass the total.
    if (size > FILE_LIMITS.resourceBytes || this.#bytes + size > FILE_LIMITS.resourceTotalBytes) {
      this.skipped = true;
      return null;
    }
    this.#bytes += size;
    return data;
  }
}
