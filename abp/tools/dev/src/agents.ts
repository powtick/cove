// The agents `bun run dev` can start, and the little the dev tool itself has
// to know about each: which adapter, which environment variables override
// the executable, and how the agent's hooks are delivered. Everything else
// comes from the adapter.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { AgentDefinition, HookEndpoint, HookSource } from "@agent-bridge/adapter";
import agy from "@agent-bridge/adapter-agy";
import claudeCode from "@agent-bridge/adapter-claude-code";
import codex from "@agent-bridge/adapter-codex";
import echo from "@agent-bridge/adapter-echo";

/** What {@link DevAgent.installHooks} gets. */
export interface HookContext {
  readonly endpoint: HookEndpoint;
  readonly env: Record<string, string>;
  readonly home: string;
}

export interface DevAgent {
  /** Name on the command line. */
  readonly name: string;
  readonly adapter: AgentDefinition;
  /** Environment variables that override the executable, first set one wins. */
  readonly binEnv: readonly string[];
  /** Command used when no override is set and the adapter's program is not on PATH. */
  readonly fallbackCommand?: () => string[];
  /** Home directory for the agent and the bridge, when the agent must not use the user's (the fake echo agent). */
  readonly home?: (runDir: string) => string;
  /**
   * For agents whose hooks are installed in a file (not passed at launch):
   * installs them for this run and says what it did. Never touches the
   * user's real configuration; returns why not when it would have to.
   */
  readonly installHooks?: (ctx: HookContext) => { installed: boolean; note: string };
  /** Shown in `--help`. */
  readonly note?: string;
}

const ECHO_AGENT = join(import.meta.dir, "echo-agent.ts");

/**
 * Installs an adapter's hooks into the file its source names, when that file
 * is in a home of its own: never the user's real configuration. Returns why
 * not when it would have to.
 */
function installFileHooks(
  ctx: HookContext,
  source: HookSource,
  options: { readonly refuse?: string; readonly facts: Readonly<Record<string, string>>; readonly endpointFile: string },
): { installed: boolean; note: string } {
  if (options.refuse) return { installed: false, note: options.refuse };
  const target = source.targets({ facts: options.facts })[0]!;
  const path = target.path!;
  const existing = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const plan = source.install(existing, { ...ctx.endpoint, file: options.endpointFile }, target);
  if (!plan.ok) return { installed: false, note: `no hooks: ${plan.error}` };
  mkdirSync(dirname(path), { recursive: true });
  if (plan.value.changed) writeFileSync(path, plan.value.after);
  writeFileSync(options.endpointFile, `${ctx.endpoint.url}\n${ctx.endpoint.token}\n`, { mode: 0o600 });
  return { installed: true, note: `hooks in ${path}` };
}

/**
 * Codex runs only hooks from a hooks.json the user trusted once. The dev
 * tool installs them only into a `CODEX_HOME` other than the user's own
 * (`~/.codex`), with the endpoint file next to them; Codex then asks to
 * trust them once.
 */
function installCodexHooks(ctx: HookContext): { installed: boolean; note: string } {
  const codexHome = ctx.env.CODEX_HOME;
  const own = resolve(join(ctx.home, ".codex"));
  const refuse =
    !codexHome || resolve(codexHome) === own || resolve(codexHome) === resolve(join(homedir(), ".codex"))
      ? "no hooks: set CODEX_HOME to a directory of its own (the dev tool never edits ~/.codex); the terminal is bridged without a session record"
      : undefined;
  const installed = installFileHooks(ctx, codex.forms.terminal!.sources.hooks!, {
    ...(refuse === undefined ? {} : { refuse }),
    facts: { home: ctx.home, codex_home: codexHome ?? "" },
    endpointFile: join(codexHome ?? "", "abp-hook-endpoint"),
  });
  return installed.note.startsWith("hooks in") ? { ...installed, note: `${installed.note} (trust them once in Codex)` } : installed;
}

/** Global file hooks for an isolated agent home. */
function installHomeHooks(ctx: HookContext, source: HookSource, endpointFile: string) {
  const refuse = resolve(ctx.home) === resolve(homedir()) ? "no hooks: set HOME to an isolated directory for the agent" : undefined;
  return installFileHooks(ctx, source, { ...(refuse === undefined ? {} : { refuse }), facts: { home: ctx.home }, endpointFile: join(ctx.home, endpointFile) });
}

export const DEV_AGENTS: readonly DevAgent[] = [
  {
    name: "echo",
    adapter: echo,
    binEnv: ["ABP_DEV_ECHO_BIN"],
    fallbackCommand: () => [process.execPath, ECHO_AGENT],
    home: (runDir) => join(runDir, "echo-home"),
    note: "the fake agent in tools/dev/src/echo-agent.ts",
  },
  {
    name: "claude-code",
    adapter: claudeCode,
    binEnv: ["ABP_DEV_CLAUDE_BIN", "ABP_DEV_CLAUDE_CODE_BIN"],
    installHooks: (ctx) => installHomeHooks(ctx, claudeCode.forms.terminal!.sources.hooks!, ".claude/abp-hook-endpoint"),
    note: "alias: claude; set HOME to an isolated home for global hooks",
  },
  {
    name: "codex",
    adapter: codex,
    binEnv: ["ABP_DEV_CODEX_BIN"],
    installHooks: installCodexHooks,
    note: "hooks are installed into $CODEX_HOME/hooks.json when CODEX_HOME is a directory of its own",
  },
  {
    name: "agy",
    adapter: agy,
    binEnv: ["ABP_DEV_AGY_BIN"],
    installHooks: (ctx) => installHomeHooks(ctx, agy.forms.terminal!.sources.hooks!, ".gemini/config/abp-hook-endpoint"),
    note: "hooks are installed into $HOME/.gemini/config/hooks.json when HOME is a directory of its own",
  },
];

export const ALIASES: Readonly<Record<string, string>> = { claude: "claude-code" };

export function findAgent(name: string): DevAgent | undefined {
  const id = ALIASES[name] ?? name;
  return DEV_AGENTS.find((a) => a.name === id);
}
