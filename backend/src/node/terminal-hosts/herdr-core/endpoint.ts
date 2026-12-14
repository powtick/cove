// Where herdr-core's default session listens (herdr-core `docs/security.md` § "State and endpoints"):
// `HC_SOCKET`, else `socket` in `~/.config/herdr-core/config.toml`, else `$XDG_RUNTIME_DIR/herdr-core/`,
// else `/run/user/<uid>/herdr-core/` when it exists, else the session's state directory.
/** Node runs only on macOS and Linux, so these paths are always slash-separated. */
const under = (base: string, ...rest: readonly string[]): string => `${base.replace(/\/+$/, "")}/${rest.join("/")}`;

export interface HerdrCoreEndpointInput {
  readonly env: Readonly<Record<string, string>>;
  readonly home: string;
  readonly uid: number;
  /** Whether that directory exists (the runtime base is used only when it does). */
  readonly dirExists: (path: string) => boolean;
  /** Reads a small file as UTF-8; undefined when it does not exist or cannot be read. */
  readonly readFile?: (path: string) => string | undefined;
}

/** The socket path of the default hc session. */
export function herdrCoreSocketPath(input: HerdrCoreEndpointInput): string {
  const override = input.env.HC_SOCKET;
  if (override !== undefined && override.length > 0) return override;

  const configHome = input.env.XDG_CONFIG_HOME;
  const configBase = configHome !== undefined && configHome.length > 0 ? configHome : under(input.home, ".config");
  const config = input.readFile?.(under(configBase, "herdr-core", "config.toml"));
  const configured = config === undefined ? undefined : configSocket(config);
  if (configured !== undefined) return configured;

  const runtimeDir = input.env.XDG_RUNTIME_DIR;
  if (runtimeDir !== undefined && runtimeDir.length > 0) {
    return under(runtimeDir, "herdr-core", "default.sock");
  }
  const runUser = `/run/user/${input.uid}`;
  if (input.dirExists(runUser)) {
    return under(runUser, "herdr-core", "default.sock");
  }
  const stateHome = input.env.XDG_STATE_HOME;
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
