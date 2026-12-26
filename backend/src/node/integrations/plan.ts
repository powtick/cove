// Pure ownership and file content decisions for global agent integrations.
import { posix, win32 } from "node:path";
import { ABP_SESSION_ENV, AGENT_ID_RE, type HookSource, type HookTarget } from "@agent-bridge/adapter";
import { BUN_EXECUTABLE, BUN_SOURCE_FLAG } from "../../platform/process.js";
import { NODE_DIR_ENV } from "../../shared/constants.js";
import { isAbsolutePathFor } from "../../shared/path-forms.js";
import { commandWord, shellWord, windowsCommandWords, windowsShellWord } from "../../shared/shell-word.js";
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

function ownsWindowsHookCommand(command: string): boolean {
  const words = windowsCommandWords(command.trim());
  if (words?.at(-2) !== "hook" || !AGENT_ID_RE.test(words.at(-1) ?? "")) return false;
  if (words.length === 3) return validHookBinary(words[0] ?? "", [], true, "win32");
  return words.length === 5 && validHookBinary(words[0] ?? "", words.slice(1, 3), true, "win32");
}

function ownsPosixHookCommand(source: string, platform: NodeJS.Platform): boolean {
  let command = source;
  if (command.startsWith(prefix)) {
    const offset = command.lastIndexOf(guard);
    if (offset < prefix.length) return false;
    const dir = command.slice(prefix.length, offset);
    const words = commandWords(dir);
    if (words?.length !== 1 || shellWord(words[0] ?? "") !== dir || !isAbsolutePathFor("posix", words[0] ?? "")) return false;
    command = command.slice(offset + guard.length);
  }
  const words = commandWords(command);
  if (words?.at(-2) !== "hook" || !AGENT_ID_RE.test(words.at(-1) ?? "")) return false;
  if (words.length === 3) return validHookBinary(words[0] ?? "", [], false, platform);
  return words.length === 5 && validHookBinary(words[0] ?? "", words.slice(1, 3), true, platform);
}

export function ownsHookCommand(command: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" ? ownsWindowsHookCommand(command) : ownsPosixHookCommand(command, platform);
}

export interface HookFile {
  readonly source: HookSource;
  readonly target: HookTarget;
  readonly agent: string;
  readonly bin: string;
  readonly args?: readonly string[] | undefined;
}

/** A word cmd.exe runs as written: no whitespace, quotes or operators. */
const PLAIN_CMD_WORD = /^[^\s\x00-\x1f"&|<>^%!();,`'*?]+$/;

export function hookCommand({ bin, args = [], agent }: HookFile, platform: NodeJS.Platform = process.platform): string {
  // The fixed Bun flag is safe unquoted as an argument. In command position, name=value can be a shell assignment.
  const prefixArgs = args.map((word) => (word === BUN_SOURCE_FLAG ? word : commandWord(word, platform)));
  // Codex runs a hook through `cmd /c "<command>"` on Windows, and its argument escaping breaks a command
  // that contains a double quote; a plain path needs none.
  const plain = platform === "win32" && agent === "codex"; // check-code: allow-agent-name Codex's cmd hook wrapper cannot run quoted words
  const plainArgs = plain ? args.map((word) => (PLAIN_CMD_WORD.test(word) ? word : commandWord(word, platform))) : prefixArgs;
  const program = platform === "win32" ? (plain && PLAIN_CMD_WORD.test(bin) ? bin : windowsShellWord(bin)) : shellWord(bin);
  return [program, ...plainArgs, "hook", agent].join(" ");
}

export function planHooks(file: HookFile, existing: string | undefined, mode: ReconcileMode, platform: NodeJS.Platform = process.platform) {
  const { source, target } = file;
  const owner = { groupName: "cove", ownsCommand: (command: string) => ownsHookCommand(command, platform) };
  if (mode === "uninstall") {
    if (existing === undefined) return { ok: true as const, value: { changed: false, after: "" } };
    return source.uninstall(existing, target, owner);
  }
  return source.install(existing, { ...owner, command: hookCommand(file, platform) }, target);
}

export function validHookBinary(bin: string, args: readonly string[] = [], absolute = true, platform: NodeJS.Platform = process.platform): boolean {
  if ((absolute && !isAbsolutePathFor(platform, bin)) || /[\r\n]/.test(bin)) return false;
  if (platform === "win32") {
    const name = win32.basename(bin).toLowerCase();
    if (args.length === 0) return name === "cove" || name === "cove.exe";
    const [flag, script] = args;
    return (
      args.length === 2 &&
      (name === BUN_EXECUTABLE || name === `${BUN_EXECUTABLE}.exe`) &&
      flag === BUN_SOURCE_FLAG &&
      !!script &&
      isAbsolutePathFor("win32", script) &&
      win32.basename(script).toLowerCase() === "cli.ts" &&
      !/[\r\n]/.test(script)
    );
  }
  if (args.length === 0) return posix.basename(bin) === "cove";
  const [flag, script] = args;
  return (
    args.length === 2 &&
    posix.basename(bin) === BUN_EXECUTABLE &&
    flag === BUN_SOURCE_FLAG &&
    !!script &&
    isAbsolutePathFor("posix", script) &&
    posix.basename(script) === "cli.ts" &&
    !/[\r\n]/.test(script)
  );
}
