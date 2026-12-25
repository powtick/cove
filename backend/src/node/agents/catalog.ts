// Data-driven agent descriptor table: probe commands, login status rules, and launch flag hooks.
// Code never branches on agent names — adding a new agent means adding one table entry here.
import { type MergedLaunchSettings, type MergeLaunchSettingsOptions, mergeLaunchSettings } from "@agent-bridge/adapter-claude-code";
import type { ConfigOption, JsonObject, Result } from "@agent-bridge/protocol";
import { launchModes } from "../../shared/agent-modes.js";

import { agyLaunchChoices, claudeLaunchChoices, codexLaunchChoices, type LaunchConfigProbe } from "./config.js";
import { claudeToolArgs, codexToolArgs, type ToolServer } from "./tool-server.js";

export type AgentLoginCheck = {
  readonly args: readonly string[];
  readonly method: string;
} & (
  | { readonly kind: "exitCode" }
  | {
      readonly kind: "output";
      readonly loggedInField?: string;
      readonly okKeywords: readonly string[];
      readonly expiredKeywords: readonly string[];
      readonly requiredKeywords: readonly string[];
    }
);

export interface AgentSetupCommand {
  readonly program: string;
  readonly args: readonly string[];
  /** Added to the setup terminal's environment. */
  readonly env?: Readonly<Record<string, string>>;
}

/** Where the vendor publishes the newest version. `{channel}`, `{os}` and `{arch}` in the address are filled in. */
export interface AgentVersionSource {
  readonly url: string;
  /** The field that holds the version in a JSON answer; without it the answer is the version itself. */
  readonly field?: string;
  /** The user's own setting that picks the release channel; the first value is the default. */
  readonly channel?: { readonly file: string; readonly key: string; readonly values: readonly [string, ...string[]] };
}

/** Prints the directory an installer works in; the program is in `bin` below it. */
export interface AgentPrefixCommand extends AgentSetupCommand {
  readonly bin: string;
}

/** Where installers put the program. The node looks there too: its own PATH can be older than the install. */
export interface AgentInstallDirs {
  /** Below the home directory. */
  readonly posix?: string;
  /** Below the directory an environment variable names. */
  readonly windows?: { readonly variable: string; readonly path: string };
  /** For an installer whose directory the user can move. */
  readonly prefix?: { readonly posix: AgentPrefixCommand; readonly windows: AgentPrefixCommand };
}

export interface AgentDescriptor {
  readonly id: string;
  readonly name: string;
  readonly binary: string;
  /** Additional executable basenames that also map to this agent (e.g. user login shells). */
  readonly extraBinaries?: readonly string[];
  readonly versionArgs: readonly string[];
  readonly installable: boolean;
  readonly alwaysInstalled?: boolean;
  readonly loginAlwaysOk?: boolean;
  /** A regular interactive terminal can host a separate foreground agent session. */
  readonly hostsForegroundAgent?: boolean;
  /** True when the product can supply third-party service credentials at launch (ABP `bridge.lifecycle@1` `external_auth`). */
  readonly supportsExternalAuth?: boolean;
  readonly loginCheck?: AgentLoginCheck;
  /** Official install command executed in a temporary setup terminal (`agent/install`). */
  readonly installCommand?: AgentSetupCommand;
  /** Install command on Windows, where the POSIX shell installers are not available. */
  readonly windowsInstallCommand?: AgentSetupCommand;
  /** The agent's own update command, executed in a temporary setup terminal (`agent/update`). */
  readonly updateCommand?: AgentSetupCommand;
  /** Without a version source the node never reports a newer version. */
  readonly versionSource?: AgentVersionSource;
  readonly installDirs?: AgentInstallDirs;
  /** Official login command executed in a temporary setup terminal (`agent/login`). It must work from a browser on another device. */
  readonly loginCommand?: AgentSetupCommand;
  /** The sign-in page hands back a code that is typed into the setup terminal. */
  readonly loginPastesCode?: boolean;
  /** CLI flag used to pass a temporary 0600 settings JSON file (e.g. `--settings`). */
  readonly settingsFlag?: string;
  /** Merges inline/extra CLI settings arguments with a settings object (and optional target file path). */
  readonly mergeSettings?: (args: readonly string[], extra?: JsonObject, options?: MergeLaunchSettingsOptions) => Result<MergedLaunchSettings, string>;
  /** Registers the session attachment directory in the adapter's launch settings. */
  readonly registersStagedDirectory?: boolean;
  /** CLI flags in `launch_params.args` that override earlier occurrences from the adapter spec. */
  readonly overrideFlags?: readonly string[];
  /** Runs the `command` launch setting and ends with it (ABP `bridge.lifecycle@1` `command`). */
  readonly runsCommand?: boolean;
  /** How the plugins' tools reach it: in its arguments, or in a file below the home directory that lists MCP servers. */
  readonly tools?: { readonly args: (server: ToolServer) => readonly string[] } | { readonly file: string };
  /** Launch configuration options advertised under ABP `bridge.lifecycle@1` (absent for terminal-only shells). */
  readonly launchConfig?: readonly ConfigOption[];
  readonly probeConfig?: (probe: LaunchConfigProbe) => Promise<ConfigOption[]>;
}

const NO_NPM = "npm was not found on this device. Install Node.js, then try again.";

/** Built-in agent catalog, indexed by ABP agent id. */
export const AGENT_CATALOG: Readonly<Record<string, AgentDescriptor>> = {
  "claude-code": {
    id: "claude-code",
    name: "Claude Code",
    binary: "claude",
    versionArgs: ["--version"],
    installable: true,
    supportsExternalAuth: true,
    loginCheck: {
      kind: "output",
      args: ["auth", "status"],
      loggedInField: "loggedIn",
      okKeywords: ["logged in", "authenticated", "active"],
      expiredKeywords: ["expired"],
      requiredKeywords: ["not logged in", "unauthenticated", "login required"],
      method: "subscription",
    },
    // Without pipefail a download that fails ends as a success of the empty script.
    installCommand: {
      program: "/bin/sh",
      args: ["-lc", "exec bash -c 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash'"],
    },
    windowsInstallCommand: {
      program: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://claude.ai/install.ps1 | iex"],
    },
    updateCommand: { program: "claude", args: ["update"] },
    versionSource: {
      url: "https://downloads.claude.ai/claude-code-releases/{channel}",
      channel: { file: ".claude/settings.json", key: "autoUpdatesChannel", values: ["latest", "stable"] },
    },
    installDirs: { posix: ".local/bin", windows: { variable: "USERPROFILE", path: ".local\\bin" } },
    // The sign-in page belongs on the device in the user's hand: `true` stands in for the browser on this one.
    loginCommand: { program: "claude", args: ["auth", "login"], env: { BROWSER: "true" } },
    loginPastesCode: true,
    settingsFlag: "--settings",
    mergeSettings: mergeLaunchSettings,
    registersStagedDirectory: true,
    overrideFlags: ["--model"],
    tools: { args: claudeToolArgs },
    probeConfig: claudeLaunchChoices,
    launchConfig: launchModes("claude-code"),
  },
  codex: {
    id: "codex",
    name: "Codex",
    binary: "codex",
    versionArgs: ["--version"],
    installable: true,
    supportsExternalAuth: true,
    loginCheck: {
      kind: "output",
      args: ["login", "status"],
      okKeywords: ["logged in", "authenticated"],
      expiredKeywords: ["expired"],
      requiredKeywords: ["not logged in", "no credentials"],
      method: "subscription",
    },
    installCommand: {
      program: "/bin/sh",
      args: ["-lc", `command -v npm >/dev/null 2>&1 || { echo "${NO_NPM}"; exit 127; }; npm install -g @openai/codex`],
    },
    windowsInstallCommand: {
      program: "cmd.exe",
      args: ["/d", "/s", "/c", `where npm >nul 2>nul || (echo ${NO_NPM}& exit 127) & npm install -g @openai/codex`],
    },
    updateCommand: { program: "codex", args: ["update"] },
    versionSource: { url: "https://registry.npmjs.org/@openai%2Fcodex/latest", field: "version" },
    installDirs: {
      prefix: {
        posix: { program: "/bin/sh", args: ["-lc", "npm prefix -g"], bin: "bin" },
        windows: { program: "cmd.exe", args: ["/d", "/s", "/c", "npm prefix -g"], bin: "" },
      },
    },
    // Plain `codex login` waits for a browser on this device.
    loginCommand: { program: "codex", args: ["login", "--device-auth"] },
    overrideFlags: ["-m", "--model"],
    tools: { args: codexToolArgs },
    probeConfig: codexLaunchChoices,
    launchConfig: launchModes("codex"),
  },
  agy: {
    id: "agy",
    name: "agy",
    binary: "agy",
    versionArgs: ["--version"],
    installable: true,
    loginCheck: { kind: "exitCode", args: ["login", "--status"], method: "subscription" },
    installCommand: {
      program: "/bin/sh",
      args: ["-lc", "exec bash -c 'set -o pipefail; curl -fsSL https://antigravity.google/cli/install.sh | bash'"],
    },
    windowsInstallCommand: {
      program: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://antigravity.google/cli/install.ps1 | iex"],
    },
    updateCommand: { program: "agy", args: ["update"] },
    // `DOWNLOAD_BASE_URL` in its install.sh.
    versionSource: { url: "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{os}_{arch}.json", field: "version" },
    installDirs: { posix: ".local/bin", windows: { variable: "LOCALAPPDATA", path: "agy\\bin" } },
    loginCommand: { program: "agy", args: ["login", "--no-browser"] },
    loginPastesCode: true,
    overrideFlags: ["--model"],
    tools: { file: ".gemini/config/mcp_config.json" },
    probeConfig: agyLaunchChoices,
    launchConfig: launchModes("agy"),
  },
  shell: {
    id: "shell",
    name: "Shell",
    binary: "/bin/sh",
    extraBinaries: ["sh", "bash", "zsh", "fish", "dash", "ksh", "ash"],
    versionArgs: [],
    installable: false,
    alwaysInstalled: true,
    loginAlwaysOk: true,
    hostsForegroundAgent: true,
    runsCommand: true,
  },
};

export function listAgentDescriptors(catalog: Readonly<Record<string, AgentDescriptor>> = AGENT_CATALOG): AgentDescriptor[] {
  return Object.values(catalog);
}
