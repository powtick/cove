// Environment values read once at process startup (the only backend module allowed to inspect env), and the
// node and hub settings.
import { homedir } from "node:os";

import { NODE_DIR_ENV } from "./constants.js";
import { cliSocketPath, defaultNodeDirectory, readHookSocketTarget } from "./node-socket.js";
import { herdrCoreTerminal } from "./terminal-hosts/herdr-core.js";

type Environment = Readonly<Record<string, string | undefined>>;

/** Environment variables are case-insensitive on Windows; plain copies of `process.env` lose that. */
export function envValue(env: Environment, name: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "win32") return env[name];
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

function homeDirectory(env: Environment, platform: NodeJS.Platform): string {
  const coveHome = nonEmpty(envValue(env, "COVE_HOME", platform));
  if (coveHome !== undefined) return coveHome;
  const names = platform === "win32" ? ["USERPROFILE", "HOME"] : ["HOME", "USERPROFILE"];
  for (const name of names) {
    const value = nonEmpty(envValue(env, name, platform));
    if (value !== undefined) return value;
  }
  return homedir();
}

function hookSocketPath(env: Environment, platform: NodeJS.Platform): string {
  const nodeDir = nonEmpty(envValue(env, NODE_DIR_ENV, platform));
  if (nodeDir) return cliSocketPath(nodeDir, platform);
  const home = homeDirectory(env, platform);
  return readHookSocketTarget(home, platform) ?? cliSocketPath(defaultNodeDirectory(home, platform), platform);
}

/** Read the launch identity before looking up a socket, loading adapters or consuming stdin. */
export function readHookEnvironment(env: Environment = process.env, platform: NodeJS.Platform = process.platform) {
  const session = nonEmpty(envValue(env, "ABP_SESSION_ID", platform));
  if (session) return { session, socketPath: hookSocketPath(env, platform) };
  const terminal = herdrCoreTerminal(env, platform);
  if (terminal) return { terminal, socketPath: hookSocketPath(env, platform) };
}

export interface ProcessEnvConfig {
  readonly home: string;
  readonly nodeDir: string;
  readonly joinToken?: string;
  readonly sessionId?: string;
  readonly install?: "docker" | "direct";
  /** `cove hub`: `COVE_HUB_DIR`, `COVE_HUB_LISTEN`, `COVE_HUB_ADDRS` (comma-separated), `COVE_DATABASE_URL`. */
  readonly hub: {
    readonly dataDir?: string;
    readonly listen?: string;
    readonly addrs?: readonly string[];
    readonly lan_addr?: string;
    readonly relay_addr?: string;
    readonly modules?: readonly string[];
    readonly databaseUrl?: string;
  };
  readonly inheritedEnv: Readonly<Record<string, string>>;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

export function readProcessEnv(env: Environment = process.env, platform: NodeJS.Platform = process.platform): ProcessEnvConfig {
  const home = homeDirectory(env, platform);
  const nodeDir = nonEmpty(envValue(env, NODE_DIR_ENV, platform)) ?? defaultNodeDirectory(home, platform);
  const joinToken = nonEmpty(envValue(env, "COVE_JOIN_TOKEN", platform));
  const sessionId = nonEmpty(envValue(env, "ABP_SESSION_ID", platform));
  const installRaw = nonEmpty(envValue(env, "COVE_INSTALL", platform));
  const install = installRaw === "docker" || installRaw === "direct" ? installRaw : undefined;

  const hubDir = nonEmpty(envValue(env, "COVE_HUB_DIR", platform));
  const hubListen = nonEmpty(envValue(env, "COVE_HUB_LISTEN", platform));
  const lan = nonEmpty(envValue(env, "COVE_HUB_LAN_ADDR", platform));
  const relay = nonEmpty(envValue(env, "COVE_HUB_RELAY_ADDR", platform));
  const hubAddrs = nonEmpty(envValue(env, "COVE_HUB_ADDRS", platform))
    ?.split(",")
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
  const databaseUrl = nonEmpty(envValue(env, "COVE_DATABASE_URL", platform));
  const modules = envValue(env, "COVE_HUB_MODULES", platform)
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const hub = {
    ...(modules === undefined ? {} : { modules }),
    ...(hubDir === undefined ? {} : { dataDir: hubDir }),
    ...(hubListen === undefined ? {} : { listen: hubListen }),
    ...(lan && { lan_addr: lan }),
    ...(relay && { relay_addr: relay }),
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
