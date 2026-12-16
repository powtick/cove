// Pure CLI flag extraction and integer option helpers.

export interface CliGlobalMeta {
  readonly json: boolean;
  readonly nodeDir?: string;
}

export interface ParsedFlags {
  readonly ok: true;
  readonly values: Readonly<Record<string, string>>;
  readonly repeated: Readonly<Record<string, string[]>>;
  readonly bools: ReadonlySet<string>;
  readonly positionals: readonly string[];
}

export type FlagParseResult = ParsedFlags | { readonly ok: false; readonly message: string };

export interface FlagSpec {
  readonly valueFlags?: readonly string[];
  readonly boolFlags?: readonly string[];
  readonly textPositionals?: boolean;
}

const TEXT_FLAGS = new Set(["--env", "--toml", "--api-key", "--efforts", "--default-effort", "--other", "--reason", "--query", "--text", "--title"]);

function splitFlag(token: string): { readonly name: string; readonly inlineVal?: string } {
  const eq = token.indexOf("=");
  return eq >= 0 ? { name: token.slice(0, eq), inlineVal: token.slice(eq + 1) } : { name: token };
}

function applyFlagToken(
  token: string,
  nextToken: string | undefined,
  sets: { readonly valueSet: ReadonlySet<string>; readonly boolSet: ReadonlySet<string> },
  state: { readonly repeated: Record<string, string[]>; readonly values: Record<string, string>; readonly bools: Set<string> },
): { readonly ok: true; readonly consumedNext: boolean } | { readonly ok: false; readonly message: string } {
  const { name, inlineVal } = splitFlag(token);
  if (sets.boolSet.has(name)) {
    if (inlineVal !== undefined) return { ok: false, message: `flag ${name} does not take a value` };
    state.bools.add(name);
    return { ok: true, consumedNext: false };
  }
  if (!sets.valueSet.has(name)) return { ok: false, message: `unknown flag: ${name}` };
  const val = inlineVal ?? nextToken;
  if (val === undefined || (!TEXT_FLAGS.has(name) && (val === "" || (inlineVal === undefined && val.startsWith("--"))))) return { ok: false, message: `flag ${name} requires a value` };
  state.values[name] = val;
  const entries = state.repeated[name] ?? [];
  entries.push(val);
  state.repeated[name] = entries;
  return { ok: true, consumedNext: inlineVal === undefined };
}

export function parseFlags(args: readonly string[], spec: FlagSpec): FlagParseResult {
  const sets = { valueSet: new Set(spec.valueFlags ?? []), boolSet: new Set(spec.boolFlags ?? []) };
  const values: Record<string, string> = {};
  const repeated: Record<string, string[]> = {};
  const state = { values, repeated, bools: new Set<string>() };
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (token === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-" || (spec.textPositionals && /\s/.test(splitFlag(token).name))) {
      positionals.push(token);
      continue;
    }
    const step = applyFlagToken(token, args[i + 1], sets, state);
    if (!step.ok) return step;
    if (step.consumedNext) i += 1;
  }
  return { ok: true, values: state.values, repeated, bools: state.bools, positionals };
}

export function parsePositiveInt(flagName: string, raw: string | undefined): { readonly ok: true; readonly value?: number } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) return { ok: true };
  if (!/^[1-9][0-9]*$/.test(raw)) return { ok: false, message: `${flagName} must be a positive integer, got ${raw}` };
  return { ok: true, value: Number(raw) };
}

export function stripGlobalFlags(argv: readonly string[]): { readonly ok: true; readonly meta: CliGlobalMeta; readonly rest: readonly string[] } | { readonly ok: false; readonly message: string } {
  let json = false;
  let nodeDir: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    const next = argv[i + 1];
    if (TEXT_FLAGS.has(token) && next !== undefined) {
      rest.push(token, next);
      i += 1;
      continue;
    }
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "--node-dir") {
      if (next === undefined) return { ok: false, message: "flag --node-dir requires a value" };
      nodeDir = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--node-dir=")) {
      nodeDir = token.slice("--node-dir=".length);
      continue;
    }
    rest.push(token);
  }
  return { ok: true, meta: { json, ...(nodeDir === undefined ? {} : { nodeDir }) }, rest };
}
