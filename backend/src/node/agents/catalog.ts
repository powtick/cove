// Data-driven agent descriptor table: probe commands, login status rules, and launch flag hooks.
// Code never branches on agent names — adding a new agent means adding one table entry here.
import { type MergedLaunchSettings, type MergeLaunchSettingsOptions, mergeLaunchSettings } from "@agent-bridge/adapter-claude-code";
import type { ConfigOption, JsonObject, Result } from "@agent-bridge/protocol";
import { launchModes } from "../../shared/agent-modes.js";

import { agyLaunchChoices, claudeLaunchChoices, codexLaunchChoices, type LaunchConfigProbe } from "./config.js";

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
  /** Official interactive login command executed in a temporary setup terminal (`agent/login`). */
  readonly loginCommand?: AgentSetupCommand;
  /** CLI flag used to pass a temporary 0600 settings JSON file (e.g. `--settings`). */
  readonly settingsFlag?: string;
  /** Merges inline/extra CLI settings arguments with a settings object (and optional target file path). */
  readonly mergeSettings?: (args: readonly string[], extra?: JsonObject, options?: MergeLaunchSettingsOptions) => Result<MergedLaunchSettings, string>;
  /** Registers the session attachment directory in the adapter's launch settings. */
  readonly registersStagedDirectory?: boolean;
  /** CLI flags in `launch_params.args` that override earlier occurrences from the adapter spec. */
  readonly overrideFlags?: readonly string[];
  /** Launch configuration options advertised under ABP `bridge.lifecycle@1` (absent for terminal-only shells). */
  readonly launchConfig?: readonly ConfigOption[];
  readonly probeConfig?: (probe: LaunchConfigProbe) => Promise<ConfigOption[]>;
}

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
    installCommand: {
      program: "/bin/sh",
      args: ["-lc", "curl -fsSL https://claude.ai/install.sh | bash"],
    },
    windowsInstallCommand: {
      program: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://claude.ai/install.ps1 | iex"],
    },
    loginCommand: {
      program: "claude",
      args: ["auth", "login"],
    },
    settingsFlag: "--settings",
    mergeSettings: mergeLaunchSettings,
    registersStagedDirectory: true,
    overrideFlags: ["--model"],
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
      args: ["-lc", "npm install -g @openai/codex"],
    },
    windowsInstallCommand: {
      program: "cmd.exe",
      args: ["/d", "/s", "/c", "npm install -g @openai/codex"],
    },
    loginCommand: {
      program: "codex",
      args: ["login"],
    },
    overrideFlags: ["-m", "--model"],
    probeConfig: codexLaunchChoices,
    launchConfig: launchModes("codex"),
  },
  agy: {
    id: "agy",
    name: "agy",
    binary: "agy",
    versionArgs: ["--version"],
    installable: false,
    loginCheck: { kind: "exitCode", args: ["login", "--status"], method: "subscription" },
    loginCommand: {
      program: "agy",
      args: ["login"],
    },
    overrideFlags: ["--model"],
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
  },
};

export function listAgentDescriptors(catalog: Readonly<Record<string, AgentDescriptor>> = AGENT_CATALOG): AgentDescriptor[] {
  return Object.values(catalog);
}
