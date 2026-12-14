// Environment values read once at process startup (the only backend module allowed to inspect env), and the
// node and hub settings.
import { homedir } from "node:os";

import { NODE_DIR_ENV } from "./constants.js";
import { cliSocketPath, defaultNodeDirectory, readHookSocketLink } from "./node-socket.js";
import { herdrCoreTerminal } from "./terminal-hosts/herdr-core.js";

type Environment = Readonly<Record<string, string | undefined>>;

function homeDirectory(env: Environment): string {
  return nonEmpty(env.COVE_HOME) ?? nonEmpty(env.HOME) ?? homedir();
}

function hookSocketPath(env: Environment): string {
  const nodeDir = env[NODE_DIR_ENV];
  if (nodeDir) return cliSocketPath(nodeDir);
  const home = homeDirectory(env);
  return readHookSocketLink(home) ?? cliSocketPath(defaultNodeDirectory(home));
}

/** Read the launch identity before looking up a socket, loading adapters or consuming stdin. */
export function readHookEnvironment(env: Environment = process.env) {
  const session = env.ABP_SESSION_ID;
  if (session) return { session, socketPath: hookSocketPath(env) };
  const terminal = herdrCoreTerminal(env);
  if (terminal) return { terminal, socketPath: hookSocketPath(env) };
}

export interface ProcessEnvConfig {
  readonly home: string;
  readonly nodeDir: string;
  readonly joinToken?: string;
  readonly sessionId?: string;
  readonly install?: "docker" | "direct";
  /** `cove hub`: `COVE_HUB_DIR`, `COVE_HUB_LISTEN`, `COVE_HUB_ADDRS` (comma-separated), `COVE_DATABASE_URL`. */
  readonly hub: { readonly dataDir?: string; readonly listen?: string; readonly addrs?: readonly string[]; readonly modules?: readonly string[]; readonly databaseUrl?: string };
  readonly inheritedEnv: Readonly<Record<string, string>>;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

export function readProcessEnv(env: Environment = process.env): ProcessEnvConfig {
  const home = homeDirectory(env);
  const nodeDir = nonEmpty(env[NODE_DIR_ENV]) ?? defaultNodeDirectory(home);
  const joinToken = nonEmpty(env.COVE_JOIN_TOKEN);
  const sessionId = nonEmpty(env.ABP_SESSION_ID);
  const installRaw = nonEmpty(env.COVE_INSTALL);
  const install = installRaw === "docker" || installRaw === "direct" ? installRaw : undefined;

  const hubDir = nonEmpty(env.COVE_HUB_DIR);
  const hubListen = nonEmpty(env.COVE_HUB_LISTEN);
  const hubAddrs = nonEmpty(env.COVE_HUB_ADDRS)
    ?.split(",")
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
  const databaseUrl = nonEmpty(env.COVE_DATABASE_URL);
  const modules = env.COVE_HUB_MODULES?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const hub = {
    ...(modules === undefined ? {} : { modules }),
    ...(hubDir === undefined ? {} : { dataDir: hubDir }),
    ...(hubListen === undefined ? {} : { listen: hubListen }),
    ...(hubAddrs === undefined ? {} : { addrs: hubAddrs }),
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
  };

  const inheritedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) inheritedEnv[k] = v;
  }

  return {
    home,
    nodeDir,
    ...(joinToken === undefined ? {} : { joinToken }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(install === undefined ? {} : { install }),
    hub,
    inheritedEnv,
  };
}
