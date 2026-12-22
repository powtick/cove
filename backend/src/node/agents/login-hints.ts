// Pure ANSI-stripping terminal output scanner that extracts login URLs and OAuth device codes
// for `agent/login` temporary terminals (`login_hint` → `_cove/agent/login_hinted`).

export interface LoginHint {
  readonly kind: "url" | "device_code";
  readonly url?: string;
  readonly code?: string;
}

// CSI sequences (`\x1b[...`), OSC sequences (`\x1b]...\x07` or `\x1b]...\x1b\\`), and 2-byte ESC codes.
const ANSI_OSC_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const ANSI_CSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_TWO_BYTE_RE = /\u001b[@-Z\\-_]/g;

/** An unfinished line is kept with its escape sequences; a link can appear in it twice, once as an OSC 8 target. */
const MAX_BUFFER_CHARS = 16_384;
const URL_RE = /https:\/\/[^\s<>"'`\])]+/g;
const URL_AT_END_RE = /https:\/\/[^\s<>"'`\])]+$/;
const URL_CHARS_RE = /^[^\s<>"'`\])]+$/;
const TRAILING_PUNCT_RE = /[.,;:!?)]+$/;
const LOOPBACK_URL_RE = /^https:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;

// Context-guided device/verification code patterns (English & Chinese CLI prompts).
const KEYWORD_CODE_PATTERNS: readonly RegExp[] = [
  /(?:device|one-time|verification|user|login)\s+(?:code|pin)\s*(?:is|:|：)?\s*([A-Z0-9]{3,5}-[A-Z0-9]{3,5}|[A-Z0-9]{6,10})\b/gi,
  /(?:enter|type|use|paste)\s+(?:the\s+|this\s+)?(?:one-time\s+|device\s+)?code\s*(?:is|:|：)?\s*([A-Z0-9]{3,5}-[A-Z0-9]{3,5}|[A-Z0-9]{6,10})\b/gi,
  /(?:设备码|验证码|一次性代码|代码)\s*(?:为|是|:|：)?\s*([A-Z0-9]{3,5}-[A-Z0-9]{3,5}|[A-Z0-9]{6,10})\b/gi,
];

// Standalone hyphenated uppercase device code such as `WDJB-MJHT` or `COVE-4829` (must contain at least one letter).
const STANDALONE_CODE_RE = /(?<![A-Za-z0-9/_-])([A-Z0-9]{4}-[A-Z0-9]{4,5})(?![A-Za-z0-9/_-])/g;
const HAS_LETTER_RE = /[A-Z]/;

/** Removes terminal ANSI escape sequences (OSC, CSI, and 2-byte ESC codes) from plain text. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_OSC_RE, "").replace(ANSI_CSI_RE, "").replace(ANSI_TWO_BYTE_RE, "");
}

function cleanUrl(raw: string): string {
  return raw.replace(TRAILING_PUNCT_RE, "");
}

function isLikelyDeviceCode(candidate: string): boolean {
  if (candidate.length < 6 || candidate.length > 12) return false;
  if (!HAS_LETTER_RE.test(candidate)) return false;
  // Reject lowercase-only words accidentally captured by case-insensitive keyword rules.
  return candidate === candidate.toUpperCase();
}

function extractUrlsFromText(text: string): string[] {
  const urls: string[] = [];
  URL_RE.lastIndex = 0;
  for (const match of text.matchAll(URL_RE)) {
    const cleaned = cleanUrl(match[0]);
    if (cleaned.length > "https://".length && !LOOPBACK_URL_RE.test(cleaned)) {
      urls.push(cleaned);
    }
  }
  return urls;
}

function extractCodesFromText(text: string): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  // Remove URLs first so query tokens or path segments inside URLs are never mistaken for device codes.
  const withoutUrls = text.replace(URL_RE, " ");

  for (const pattern of KEYWORD_CODE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of withoutUrls.matchAll(pattern)) {
      const code = match[1];
      if (code && isLikelyDeviceCode(code) && !seen.has(code)) {
        seen.add(code);
        codes.push(code);
      }
    }
  }

  STANDALONE_CODE_RE.lastIndex = 0;
  for (const match of withoutUrls.matchAll(STANDALONE_CODE_RE)) {
    const code = match[1];
    if (code && isLikelyDeviceCode(code) && !seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return codes;
}

/**
 * Pure incremental scanner for interactive `agent/login` PTY output.
 * Buffers incomplete lines across chunks, strips ANSI escapes, joins a link that was broken at the terminal's width,
 * pairs device codes with the most recently seen login URL, and deduplicates emitted hints.
 */
export class LoginHintScanner {
  /** The unfinished last line, escape sequences included: one can be split between two chunks. */
  #tail = "";
  /** Rows as wide as the terminal that ended inside a link; the next row may carry the rest of it. */
  #open: string | undefined;
  #lastUrl: string | undefined;
  readonly #emitted = new Set<string>();

  /**
   * Feeds a newly decoded text chunk and returns any newly discovered login hints. A program's own output has no line
   * breaks inside a link, but a repainted screen (after a node restart) breaks it at `cols`.
   */
  feed(chunk: string, cols?: number): LoginHint[] {
    if (chunk.length === 0) return [];
    // A `\r` at the end may be half of a line break.
    const lines = `${this.#tail}${chunk}`.split(/\r\n|\n|\r(?!$)/);
    this.#tail = (lines.pop() ?? "").slice(-MAX_BUFFER_CHARS);

    const hints: LoginHint[] = [];
    for (const line of lines) this.#scanLine(stripAnsi(line), cols, hints);
    // Also inspect completed tokens inside the live prompt tail (delimited by trailing whitespace)
    // so prompts that wait on the same line without `\n` still surface hints immediately.
    const prompt = stripAnsi(this.#tail);
    if (/[^\S\r]$/.test(prompt)) {
      this.#scanOpen(hints);
      this.#scanSegment(prompt, hints);
    }
    return hints;
  }

  /** Flushes any remaining buffered tail (e.g. when the setup process exits). */
  flush(): LoginHint[] {
    const hints: LoginHint[] = [];
    this.#scanLine(stripAnsi(this.#tail), undefined, hints);
    this.#scanOpen(hints);
    this.#tail = "";
    return hints;
  }

  #scanLine(line: string, cols: number | undefined, out: LoginHint[]): void {
    let text = line;
    if (this.#open !== undefined) {
      if (URL_CHARS_RE.test(line)) {
        text = this.#open + line;
        this.#open = undefined;
      } else this.#scanOpen(out);
    }
    if (line.length === cols && URL_AT_END_RE.test(text)) this.#open = text;
    else this.#scanSegment(text, out);
  }

  #scanOpen(out: LoginHint[]): void {
    const open = this.#open;
    this.#open = undefined;
    if (open !== undefined) this.#scanSegment(open, out);
  }

  #scanSegment(segment: string, out: LoginHint[]): void {
    const urls = extractUrlsFromText(segment);
    const codes = extractCodesFromText(segment);

    for (const url of urls) {
      this.#lastUrl = url;
      // When the same line carries both a URL and a device code, emit one combined device_code hint below.
      if (codes.length === 0) {
        this.#emit({ kind: "url", url }, out);
      }
    }

    for (const code of codes) {
      this.#emit(
        {
          kind: "device_code",
          ...(this.#lastUrl === undefined ? {} : { url: this.#lastUrl }),
          code,
        },
        out,
      );
    }
  }

  #emit(hint: LoginHint, out: LoginHint[]): void {
    const key = `${hint.kind}\0${hint.url ?? ""}\0${hint.code ?? ""}`;
    if (this.#emitted.has(key)) return;
    this.#emitted.add(key);
    out.push(hint);
  }
}
