// Where herdr-core's default session listens (herdr-core `docs/security.md` § "State and endpoints"):
// macOS/Linux: `HC_SOCKET`, else `socket` in `~/.config/herdr-core/config.toml`, else `$XDG_RUNTIME_DIR/herdr-core/`,
// else `/run/user/<uid>/herdr-core/` when it exists, else the session's state directory.
// Windows: `HC_SOCKET`, else `socket` in `%APPDATA%\herdr-core\config.toml`, else the default named pipe
// `\\.\pipe\herdr-core-<USERNAME ascii alphanumeric>-default.sock`.
const under = (base: string, ...rest: readonly string[]): string => `${base.replace(/\/+$/, "")}/${rest.join("/")}`;
const underWin = (base: string, ...rest: readonly string[]): string => `${base.replace(/[\\/]+$/, "")}\\${rest.join("\\")}`;
const PIPE_PREFIX = "\\\\.\\pipe\\";
const PIPE_MAX = 256;

/** Windows environment names are case-insensitive; plain environment snapshots keep their original casing. */
function envGet(env: Readonly<Record<string, string>>, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

export interface HerdrCoreEndpointInput {
  readonly env: Readonly<Record<string, string>>;
  readonly home: string;
  readonly uid: number;
  /** Whether that directory exists (the runtime base is used only when it does). */
  readonly dirExists: (path: string) => boolean;
  /** Reads a small file as UTF-8; undefined when it does not exist or cannot be read. */
  readonly readFile?: (path: string) => string | undefined;
  readonly platform?: NodeJS.Platform;
}

function configFile(input: HerdrCoreEndpointInput, platform: NodeJS.Platform): string | undefined {
  const configHome = envGet(input.env, "XDG_CONFIG_HOME");
  if (platform === "win32") {
    const appData = envGet(input.env, "APPDATA");
    const base = configHome !== undefined && configHome.length > 0 ? configHome : appData !== undefined && appData.length > 0 ? appData : underWin(input.home, "AppData", "Roaming");
    return underWin(base, "herdr-core", "config.toml");
  }
  const base = configHome !== undefined && configHome.length > 0 ? configHome : under(input.home, ".config");
  return under(base, "herdr-core", "config.toml");
}

function windowsDefaultPipe(env: Readonly<Record<string, string>>, home: string): string {
  const username = envGet(env, "USERNAME");
  const raw =
    username !== undefined && username.length > 0
      ? username
      : (home
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .at(-1) ?? "");
  const maxUser = Math.max(0, PIPE_MAX - `${PIPE_PREFIX}herdr-core-`.length - "-default.sock".length);
  const user = raw.replace(/[^A-Za-z0-9]/g, "").slice(0, maxUser);
  return `${PIPE_PREFIX}herdr-core-${user}-default.sock`;
}

/** The socket path or named pipe of the default hc session. */
export function herdrCoreSocketPath(input: HerdrCoreEndpointInput): string {
  const platform = input.platform ?? "linux";
  const override = envGet(input.env, "HC_SOCKET");
  if (override !== undefined && override.length > 0) return override;

  const configured = configSocket(input.readFile?.(configFile(input, platform) ?? "") ?? "");
  if (configured !== undefined) return configured;

  if (platform === "win32") return windowsDefaultPipe(input.env, input.home);

  const runtimeDir = envGet(input.env, "XDG_RUNTIME_DIR");
  if (runtimeDir !== undefined && runtimeDir.length > 0) {
    return under(runtimeDir, "herdr-core", "default.sock");
  }
  const runUser = `/run/user/${input.uid}`;
  if (input.dirExists(runUser)) {
    return under(runUser, "herdr-core", "default.sock");
  }
  const stateHome = envGet(input.env, "XDG_STATE_HOME");
  const stateBase = stateHome !== undefined && stateHome.length > 0 ? stateHome : under(input.home, ".local", "state");
  return under(stateBase, "herdr-core", "default", "default.sock");
}

/** The top-level `socket` key of herdr-core's config; keys under a table do not count. */
function configSocket(text: string): string | undefined {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) return undefined;
    const literal = /^socket\s*=\s*'([^']*)'\s*(?:#.*)?$/.exec(line);
    if (literal !== null) return literal[1];
    const basic = /^socket\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(line);
    if (basic !== null) return (basic[1] ?? "").replace(/\\(["\\])/g, "$1");
  }
  return undefined;
}

/** How Cove starts a stopped core (`hc server start`); macOS uses the registered LaunchAgent instead. */
export function herdrCoreStartCommand(input: {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string>>;
  readonly exists: (path: string) => boolean;
}): readonly string[] | undefined {
  if (input.platform === "darwin") return undefined;
  if (input.platform === "win32") {
    const local = envGet(input.env, "LOCALAPPDATA");
    if (local !== undefined && local.length > 0) {
      const hc = underWin(local, "Programs", "herdr-core", "hc.exe");
      if (input.exists(hc)) return [hc, "server", "start"];
    }
  }
  return ["hc", "server", "start"];
}
