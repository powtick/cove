// Pure ownership and file content decisions for global agent integrations.
import { basename, isAbsolute } from "node:path";
import { ABP_SESSION_ENV, AGENT_ID_RE, type HookSource, type HookTarget } from "@agent-bridge/adapter";
import { BUN_EXECUTABLE, BUN_SOURCE_FLAG } from "../../platform/process.js";
import { NODE_DIR_ENV } from "../../shared/constants.js";
import { shellWord } from "../../shared/shell-word.js";
import { TERMINAL_ID_ENV } from "../../shared/terminal-hosts/herdr-core.js";

export type ReconcileMode = "check" | "install" | "uninstall";

/** Read literal shell words, including adjacent quoted pieces, without executing substitutions or operators. */
function commandWords(source: string): string[] | undefined {
  const text = source.trim();
  const part = /[ \t]+|'[^']*'|"(?:\\[\s\S]|[^"\\`$]|\$(?!\())*"|\\[\s\S]|[^\s"'\\;&|<>()`]+/gy;
  const words: string[] = [];
  let word: string | undefined;
  while (part.lastIndex < text.length) {
    if (word === undefined && text[part.lastIndex] === "#") {
      if (text.slice(part.lastIndex).includes("\n")) return undefined;
      break;
    }
    const token = part.exec(text)?.[0];
    if (token === undefined) return undefined;
    if (token[0] === " " || token[0] === "\t") {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (token !== "\\\n") word = (word ?? "") + shellLiteral(token);
  }
  if (word !== undefined) words.push(word);
  return words;
}

function shellLiteral(token: string): string {
  if (token.startsWith("'")) return token.slice(1, -1);
  if (token.startsWith('"')) return token.slice(1, -1).replace(/\\([\\"$`\n])/g, (_, char: string) => (char === "\n" ? "" : char));
  return token.startsWith("\\") ? token.slice(1) : token;
}

// Match the exact shell preamble in managed configurations, never an arbitrary wrapper.
const prefix = `[ -n "$${ABP_SESSION_ENV}$${TERMINAL_ID_ENV}" ] || exit 0; [ -n "$${NODE_DIR_ENV}" ] || export ${NODE_DIR_ENV}=`;
const guard = `; [ -S "$${NODE_DIR_ENV}/cli.sock" ] || exit 0; exec `;

export function ownsHookCommand(command: string): boolean {
  if (command.startsWith(prefix)) {
    const offset = command.lastIndexOf(guard);
    if (offset < prefix.length) return false;
    const dir = command.slice(prefix.length, offset);
    const words = commandWords(dir);
    if (words?.length !== 1 || shellWord(words[0] ?? "") !== dir || !isAbsolute(words[0] ?? "")) return false;
    command = command.slice(offset + guard.length);
  }
  const words = commandWords(command);
  if (words?.at(-2) !== "hook" || !AGENT_ID_RE.test(words.at(-1) ?? "")) return false;
  if (words.length === 3) return validHookBinary(words[0] ?? "", [], false);
  return words.length === 5 && validHookBinary(words[0] ?? "", words.slice(1, 3));
}

export interface HookFile {
  readonly source: HookSource;
  readonly target: HookTarget;
  readonly agent: string;
  readonly bin: string;
  readonly args?: readonly string[] | undefined;
}

export function hookCommand({ bin, args = [], agent }: HookFile): string {
  // The fixed Bun flag is safe unquoted as an argument. In command position, name=value can be a shell assignment.
  const prefixArgs = args.map((word) => (word === BUN_SOURCE_FLAG ? word : shellWord(word)));
  return [shellWord(bin), ...prefixArgs, "hook", agent].join(" ");
}

export function planHooks(file: HookFile, existing: string | undefined, mode: ReconcileMode) {
  const { source, target } = file;
  const owner = { groupName: "cove", ownsCommand: ownsHookCommand };
  if (mode === "uninstall") {
    if (existing === undefined) return { ok: true as const, value: { changed: false, after: "" } };
    return source.uninstall(existing, target, owner);
  }
  return source.install(existing, { ...owner, command: hookCommand(file) }, target);
}

export function validHookBinary(bin: string, args: readonly string[] = [], absolute = true): boolean {
  if ((absolute && !isAbsolute(bin)) || /[\r\n]/.test(bin)) return false;
  if (args.length === 0) return basename(bin) === "cove";
  const [flag, script] = args;
  return args.length === 2 && basename(bin) === BUN_EXECUTABLE && flag === BUN_SOURCE_FLAG && !!script && isAbsolute(script) && basename(script) === "cli.ts" && !/[\r\n]/.test(script);
}
