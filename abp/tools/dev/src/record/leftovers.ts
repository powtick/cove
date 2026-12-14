// What a fixture must not hold once the recorder replaced what depends on
// the machine it was recorded on: home directory paths, local network
// addresses, email addresses and token shapes. The recorder checks every
// file of a staged fixture with these rules, and base64 in it decoded too,
// before writing it; a finding means a replacement is missing.

/** One thing left over from the machine a fixture was recorded on. */
export interface Leftover {
  readonly path: string;
  /** 1-based line of the match in the checked text (0: in the path). */
  readonly line: number;
  readonly rule: string;
  /** Set when the match was inside base64 that decoded to text. */
  readonly encoded?: true;
}

interface Rule {
  readonly id: string;
  readonly pattern: RegExp;
  /** A match that is fine after all (placeholders). */
  readonly allow?: (match: string) => boolean;
}

const PLACEHOLDER_DOMAIN = /@(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|invalid|test|localhost)$/i;

/** Rules for every file. Patterns are global regular expressions. */
const RULES: readonly Rule[] = [
  // Home directories on Linux and macOS, and user profiles on Windows.
  { id: "home-path", pattern: /\/(?:home|Users)\/[A-Za-z0-9._-]+/g },
  { id: "home-path", pattern: /\b[A-Za-z]:\\+Users\\+[A-Za-z0-9._-]+/g },
  // RFC 1918, link-local and shared address space (not loopback, not documentation ranges).
  {
    id: "local-address",
    pattern:
      /(?<![\d.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?!\.?\d)/g,
  },
  // Email addresses (the domain starts with a letter, so `id@1.yaml` is not one),
  // except no-reply addresses and reserved example domains.
  {
    id: "email",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    allow: (m) => /no-?reply/i.test(m) || PLACEHOLDER_DOMAIN.test(m),
  },
  // Common token shapes.
  { id: "token", pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g },
  { id: "token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g },
  { id: "token", pattern: /\bgithub_pat_[A-Za-z0-9_]{30,}/g },
  { id: "token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { id: "token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: "token", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: "token", pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { id: "token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: "token", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { id: "token", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

/** Files whose strings may hold base64-encoded bytes (bridge inputs, writes, typed keys). */
function mayHoldBase64(path: string): boolean {
  return /\.(?:json|jsonl|cast)$/.test(path);
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

const BASE64_RUN = /[A-Za-z0-9+/]{16,}={0,2}/g;

/** Decodes standard base64 to text, or `undefined` when it is not base64 of printable UTF-8. */
export function decodeBase64Text(token: string): string | undefined {
  if (token.length % 4 === 1) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(token.padEnd(Math.ceil(token.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  // Mostly printable: tabs, newlines, carriage returns and escape sequences are fine.
  let control = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x1b) control++;
  }
  return control * 10 > text.length ? undefined : text;
}

/** What is left over in one file of a fixture (its path, relative to the fixture, is checked too). */
export function leftovers(path: string, text: string): Leftover[] {
  const found: Leftover[] = [];
  const scan = (body: string, encoded: boolean, lineOf: (index: number) => number, depth: number): void => {
    for (const rule of RULES) {
      for (const m of body.matchAll(rule.pattern)) {
        if (rule.allow?.(m[0])) continue;
        found.push({ path, line: lineOf(m.index), rule: rule.id, ...(encoded ? { encoded: true as const } : {}) });
      }
    }
    if (depth >= 2 || !mayHoldBase64(path)) return;
    for (const m of body.matchAll(BASE64_RUN)) {
      const decoded = decodeBase64Text(m[0]);
      if (decoded === undefined) continue;
      const line = lineOf(m.index);
      scan(decoded, true, () => line, depth + 1);
    }
  };
  scan(path, false, () => 0, 2);
  scan(text, false, (index) => lineAt(text, index), 0);
  return found;
}
