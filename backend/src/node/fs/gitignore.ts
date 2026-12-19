// Minimal `.gitignore` rule matching for the file-system search: the subset people rely on
// (names, anchored paths, directories, `*`, `**`, `?`, comments and negation), without running git.
export interface IgnoreRule {
  readonly base: string;
  readonly pattern: string;
  readonly regex: RegExp;
  readonly negate: boolean;
  readonly directoryOnly: boolean;
  readonly anchored: boolean;
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function starToken(pattern: string, index: number): { source: string; next: number } {
  let run = 1;
  while (pattern[index + run] === "*") run += 1;
  const end = index + run;
  const left = index === 0 || pattern[index - 1] === "/";
  const right = end === pattern.length || pattern[end] === "/";
  if (run === 2 && left && right) {
    if (index === 0 && end === pattern.length) return { source: ".*", next: end - 1 };
    if (end < pattern.length) return { source: "(?:.*/)?", next: end };
    return { source: ".*", next: end - 1 };
  }
  return { source: "[^/]*", next: index };
}

function classToken(pattern: string, index: number): { source: string; next: number } {
  const end = pattern.indexOf("]", index + 1);
  if (end < 0) return { source: "\\[", next: index };
  const body = pattern.slice(index + 1, end);
  const negated = body.startsWith("!");
  const inner = negated ? body.slice(1) : body;
  return { source: `[${negated ? "^" : ""}${inner.replace(/\\/g, "\\\\")}]`, next: end };
}

function charToken(pattern: string, index: number): { source: string; next: number } {
  const char = pattern[index] ?? "";
  if (char === "\\") {
    const next = pattern[index + 1];
    return next === undefined ? { source: "\\\\", next: index } : { source: escapeRegex(next), next: index + 1 };
  }
  return { source: escapeRegex(char), next: index };
}

function globToRegex(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i] ?? "";
    const token = char === "*" ? starToken(pattern, i) : char === "?" ? { source: "[^/]", next: i } : char === "[" ? classToken(pattern, i) : charToken(pattern, i);
    out += token.source;
    i = token.next;
  }
  return new RegExp(`^${out}$`);
}

/** Removes trailing spaces unless the last one is escaped with a backslash, as git does. */
function trimTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") {
    let slashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === "\\"; i -= 1) slashes += 1;
    if (slashes % 2 === 1) break;
    end -= 1;
  }
  return line.slice(0, end);
}

/** Parses one `.gitignore` file; `base` is its directory relative to the search root (`""` for the root). */
export function parseIgnoreFile(text: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = trimTrailingSpaces(rawLine);
    if (line.length === 0 || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    }
    let directoryOnly = false;
    if (line.endsWith("/")) {
      directoryOnly = true;
      line = line.replace(/\/+$/, "");
    }
    if (line.length === 0) continue;
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (line.length === 0) continue;
    rules.push({ base, pattern: line, regex: globToRegex(line), negate, directoryOnly, anchored });
  }
  return rules;
}

function matchesRule(rule: IgnoreRule, relative: string, name: string, isDirectory: boolean): boolean {
  if (rule.directoryOnly && !isDirectory) return false;
  if (rule.anchored) {
    const scoped = rule.base.length === 0 ? relative : relative.startsWith(`${rule.base}/`) ? relative.slice(rule.base.length + 1) : undefined;
    return scoped !== undefined && rule.regex.test(scoped);
  }
  return rule.regex.test(name);
}

/** Whether an entry (`relative` uses `/` separators from the search root) is ignored by `rules`, last rule winning. */
export function isIgnored(rules: readonly IgnoreRule[], relative: string, name: string, isDirectory: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (matchesRule(rule, relative, name, isDirectory)) ignored = !rule.negate;
  }
  return ignored;
}
