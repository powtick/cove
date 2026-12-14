#!/usr/bin/env bun
// `bun run dev <agent> [options] [-- <agent arguments>]`: runs an agent in
// this terminal with the ABP bridge behind it. See tools/dev/README.md.
import { existsSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { DEV_AGENTS, findAgent } from "./agents.js";
import { startAggregate } from "./aggregate.js";
import { DEFAULT_ENV_FILE, loadAgentEnv } from "./env-file.js";
import { processTerminal, startLive } from "./live.js";

const REPO = join(import.meta.dir, "..", "..", "..");
const DEFAULT_PORT = 47501;

/** A path relative to the repository when it is inside it, absolute otherwise. */
const shown = (path: string) => {
  const rel = relative(process.cwd(), path);
  return rel === "" ? "." : rel.startsWith("..") ? path : rel;
};

const USAGE = `Usage: bun run dev <agent> [options] [-- <agent arguments>]

Runs an agent in this terminal, exactly as if you ran it yourself, with the
ABP bridge behind it: hooks, session records, OSC 7501 and screen snapshots
go to the bridge, and ABP clients can connect over WebSocket.

claude-code and codex are the real agents: they call their model services.
echo is a fake agent for trying the tool out; it calls nothing.

Agents:
${DEV_AGENTS.map((a) => `  ${a.name.padEnd(12)} ${a.note ?? ""}`).join("\n")}

Options:
  --cwd <dir>        working directory of the agent (default: the directory you ran the command in)
  --port <n>         port of the client WebSocket (default ${DEFAULT_PORT}; 0 picks a free one)
  --host <address>   address to listen on (default 127.0.0.1); beyond loopback a random token is required
  --env-file <path>  local agent environment file (default .abp-dev/agent-env.json)
  --runs <dir>       where run directories go (default .abp-dev/runs)
  -h, --help         show this help

Arguments after -- go to the agent unchanged (for example permission flags).

Several bridges as one (each \`bun run dev\` prints its client address):
  bun run dev aggregate <bridge address>... [--port <n>] [--host <address>] [--mirror <file>]
`;

const AGGREGATE_USAGE = `Usage: bun run dev aggregate <bridge address>... [options]

Runs an ABP aggregator in front of the bridges at these WebSocket addresses
(for example ws://127.0.0.1:47501/abp from \`bun run dev\`). Clients connect to
the aggregator as to one bridge: they list every bridge's sessions, act on any
of them and attach to their terminals.

Options:
  --port <n>         port of the client WebSocket (default ${DEFAULT_PORT + 100}; 0 picks a free one)
  --host <address>   address to listen on (default 127.0.0.1); beyond loopback a random token is required
  --mirror <file>    keep a copy of every bridge's sessions in this SQLite file; it answers reads while a bridge is away
  -h, --help         show this help
`;

function fail(message: string, code = 2): never {
  process.stderr.write(`abp dev: ${message}\n`);
  process.exit(code);
}

interface Parsed {
  agent?: string;
  cwd?: string;
  port: number;
  host: string;
  envFile: string;
  runs: string;
  args: string[];
}

/** A port option's value, or a failure. */
function portOf(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail("--port must be a port number");
  return port;
}

function parse(argv: readonly string[]): Parsed {
  const out: Parsed = {
    port: DEFAULT_PORT,
    host: "127.0.0.1",
    envFile: DEFAULT_ENV_FILE,
    runs: join(REPO, ".abp-dev", "runs"),
    args: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${arg} needs a value`);
      return v;
    };
    if (arg === "--") {
      out.args = argv.slice(i + 1);
      break;
    }
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    if (arg === "--cwd") out.cwd = value();
    else if (arg === "--port") out.port = portOf(value());
    else if (arg === "--host") out.host = value();
    else if (arg === "--env-file") out.envFile = value();
    else if (arg === "--runs") out.runs = value();
    else if (arg.startsWith("-")) fail(`unknown option ${arg} (agent arguments go after --)`);
    else if (out.agent === undefined) out.agent = arg;
    else fail(`unexpected argument ${arg} (agent arguments go after --)`);
  }
  return out;
}

/** Where the user ran `bun run dev` (`bun run` itself moves to the repository root). */
function invokedFrom(): string {
  const pwd = process.env.PWD;
  return pwd && existsSync(pwd) && statSync(pwd).isDirectory() ? pwd : process.cwd();
}

async function aggregate(argv: readonly string[]): Promise<void> {
  const upstreams: string[] = [];
  let port = DEFAULT_PORT + 100;
  let host = "127.0.0.1";
  let mirror: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${arg} needs a value`);
      return v;
    };
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(AGGREGATE_USAGE);
      process.exit(0);
    }
    if (arg === "--port") {
      port = portOf(value());
    } else if (arg === "--host") host = value();
    else if (arg === "--mirror") mirror = resolve(invokedFrom(), value());
    else if (arg.startsWith("-")) fail(`unknown option ${arg}`);
    else if (/^wss?:\/\//.test(arg)) upstreams.push(arg);
    else fail(`${arg} is not a WebSocket address (ws://…)`);
  }
  if (upstreams.length === 0) {
    process.stderr.write(AGGREGATE_USAGE);
    process.exit(2);
  }
  const run = await startAggregate({ upstreams, host, port, ...(mirror === undefined ? {} : { mirror }), log: (line) => process.stderr.write(`abp aggregate: ${line}\n`) }).catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error), 1),
  );
  const lines = [
    `abp aggregate: in front of ${run.hosts.length} bridge${run.hosts.length === 1 ? "" : "s"}`,
    ...run.hosts.map((h) => `  ${h.host.id.padEnd(28)} ${h.url.replace(/\?.*$/, "")}`),
    `  clients  ${run.server.url}`,
    ...(mirror ? [`  mirror   ${shown(mirror)}`] : []),
  ];
  process.stderr.write(`${lines.join("\n")}\n`);
  const stop = (code: number) => void run.stop().finally(() => process.exit(code));
  process.on("SIGINT", () => stop(130));
  process.on("SIGTERM", () => stop(143));
}

async function main(): Promise<void> {
  if (process.argv[2] === "aggregate") return aggregate(process.argv.slice(3));
  const options = parse(process.argv.slice(2));
  if (options.agent === undefined) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const agent = findAgent(options.agent);
  if (!agent) fail(`unknown agent ${options.agent}; known: ${DEV_AGENTS.map((a) => a.name).join(", ")} (alias claude)`);

  const cwd = resolve(invokedFrom(), options.cwd ?? ".");
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) fail(`${cwd} is not a directory`);

  let secretEnv: Record<string, string>;
  try {
    const loaded = loadAgentEnv(resolve(invokedFrom(), options.envFile), agent);
    for (const warning of loaded.warnings) process.stderr.write(`abp dev: ${warning}\n`);
    secretEnv = loaded.vars;
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  const run = await startLive({
    agent,
    cwd,
    args: options.args,
    host: options.host,
    port: options.port,
    runsRoot: resolve(invokedFrom(), options.runs),
    terminal: processTerminal(),
    secretEnv,
    announce(info) {
      const lines = [
        `abp dev: ${agent.adapter.name}${info.agentVersion ? ` ${info.agentVersion}` : ""} in ${cwd}`,
        `  session  ${info.session}`,
        `  clients  ${info.url}`,
        `  run dir  ${shown(info.runDir)}`,
        ...(Object.keys(secretEnv).length > 0 ? [`  env      ${Object.keys(secretEnv).length} variables from the local agent environment file`] : []),
      ];
      process.stderr.write(`${lines.join("\n")}\n`);
    },
  }).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error), 1));

  const shutdown = (code: number) => {
    void run.stop().finally(() => process.exit(code));
  };
  // Keys go to the agent in raw mode, so these come only from outside (kill, a closed terminal).
  process.on("SIGINT", () => shutdown(130));
  process.on("SIGTERM", () => shutdown(143));
  process.on("SIGHUP", () => shutdown(129));

  const code = await run.exited;
  await run.stop();
  process.stderr.write(`abp dev: ${agent.adapter.name} exited${code === null ? "" : ` with ${code}`}; run dir ${shown(run.runDir)}\n`);
  process.exit(code ?? 0);
}

await main();
