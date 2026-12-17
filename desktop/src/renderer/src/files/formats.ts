import { FILE_LIMITS } from "@design/fixtures/file-kinds.js";

/*
 * Reading data files for their rendered views (design/files.md §7): CSV and TSV as rows, JSON as a tree. Pure, so
 * the tests read them as the views do; the views draw at most `TABLE_PAGE` rows at a time.
 */

/** Rows drawn at once; “Show more rows” adds as many again (the shared `FILE_LIMITS`). */
export const TABLE_PAGE = FILE_LIMITS.tablePage;
/** Rows read at all: a bigger file shows its first ones and says so. */
export const TABLE_MAX_ROWS = FILE_LIMITS.tableMaxRows;

export interface Table {
  rows: string[][];
  /** How many columns the widest row has. */
  width: number;
  /** More rows than `TABLE_MAX_ROWS`: only the first are here. */
  cut: boolean;
}

/** Reads fields one character at a time; `row` and `rows` fill as lines end. */
class TableReader {
  rows: string[][] = [];
  width = 0;
  #row: string[] = [];
  #field = "";
  #started = false;

  char(ch: string) {
    this.#field += ch;
    this.#started = true;
  }

  field() {
    this.#row.push(this.#field);
    this.#field = "";
    this.#started = true;
  }

  line() {
    this.field();
    this.rows.push(this.#row);
    this.width = Math.max(this.width, this.#row.length);
    this.#row = [];
    this.#started = false;
  }

  end(): Table {
    if (this.#started) this.line();
    return { rows: this.rows, width: this.width, cut: false };
  }
}

/** Where a quoted CSV field ends: the index after its closing quote, with `""` read as one quote. */
function quoted(body: string, from: number, reader: TableReader): number {
  let i = from;
  while (i < body.length) {
    const ch = body[i] as string;
    if (ch === '"' && body[i + 1] === '"') {
      reader.char('"');
      i += 2;
    } else if (ch === '"') return i + 1;
    else {
      reader.char(ch);
      i += 1;
    }
  }
  return i;
}

/**
 * CSV (RFC 4180: quoted fields with `""`, line breaks inside quotes, CRLF) or TSV (a tab between fields, no quoting).
 * A blank last line is not a row.
 */
export function parseTable(text: string, separator: "," | "\t"): Table {
  const reader = new TableReader();
  const body = text.replace(/^\uFEFF/, "");
  let fieldStart = true;
  let i = 0;
  while (i < body.length) {
    const ch = body[i] as string;
    if (ch === '"' && separator === "," && fieldStart) {
      i = quoted(body, i + 1, reader);
      fieldStart = false;
      continue;
    }
    if (ch === separator) reader.field();
    else if (ch === "\n" || ch === "\r") {
      reader.line();
      if (ch === "\r" && body[i + 1] === "\n") i += 1;
      if (reader.rows.length > TABLE_MAX_ROWS) return { rows: reader.rows.slice(0, TABLE_MAX_ROWS), width: reader.width, cut: true };
    } else reader.char(ch);
    fieldStart = ch === separator || ch === "\n" || ch === "\r";
    i += 1;
  }
  return reader.end();
}

/** The parsed value, or why it is not JSON. */
export function parseJson(text: string): { value: unknown } | { error: string } {
  try {
    const value: unknown = JSON.parse(text);
    return { value };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** A node's children as [key, value] pairs: an array's indexes, an object's keys in their order; null for a leaf. */
export function entriesOf(value: unknown): [string, unknown][] | null {
  if (Array.isArray(value)) return value.map((v, i) => [String(i), v]);
  if (value && typeof value === "object") return Object.entries(value);
  return null;
}
