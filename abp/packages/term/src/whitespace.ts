// Unicode White_Space, used for trimming so that every implementation trims
// the same characters (no byte order mark, unlike `String.prototype.trim`).
const WHITE_SPACE = "[\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const LEADING = new RegExp(`^${WHITE_SPACE}+`);
const TRAILING = new RegExp(`${WHITE_SPACE}+$`);

export function trimStart(text: string): string {
  return text.replace(LEADING, "");
}

export function trimEnd(text: string): string {
  return text.replace(TRAILING, "");
}

export function trim(text: string): string {
  return trimEnd(trimStart(text));
}
