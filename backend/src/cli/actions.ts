// What a parsed `cove` command is: one operation call, or a short sequence the CLI runs itself.
import type { JsonValue } from "@agent-bridge/protocol";

import type { CliGlobalMeta } from "./flags.js";

export type { CliGlobalMeta } from "./flags.js";

export interface ParseCliOptions {
  readonly sessionId?: string | undefined;
  readonly resolveCwd: (path?: string) => string;
  readonly generateRequestId: () => string;
  /** This device's IANA time zone, for a task's times. */
  readonly timezone?: () => string;
}

/** One validated operation call; `op` is already known to be callable from the CLI. */
export interface CliCallStep {
  readonly op: string;
  readonly params: JsonValue;
}

/** One close call, with the session it targets for the per-session report. */
export interface CliCloseStep extends CliCallStep {
  readonly session: string;
}

/** How long a command that waits for a turn reports before giving up and printing the stage it saw. */
export interface CliWaitPlan {
  readonly timeoutSeconds: number;
}

export type CliAction =
  | {
      readonly kind: "topic_repo";
      readonly topic?: string | undefined;
      readonly add: boolean;
      readonly ref: string;
      readonly device?: string | undefined;
      readonly note?: string | undefined;
      readonly meta: CliGlobalMeta;
    }
  | { readonly kind: "events"; readonly sessions: readonly string[]; readonly meta: CliGlobalMeta }
  | { readonly kind: "skill" }
  | { readonly kind: "help"; readonly command?: string }
  | { readonly kind: "call"; readonly op: string; readonly params: JsonValue; readonly meta: CliGlobalMeta }
  /** Writes the example library, or adds a plugin to one. */
  | { readonly kind: "plugin_new"; readonly folder: string; readonly id?: string; readonly name?: string; readonly meta: CliGlobalMeta }
  /** Installs a plugin from a folder here or a repository, or upgrades it. */
  | {
      readonly kind: "plugin_install";
      readonly from: { readonly url: string } | { readonly folder: string };
      readonly plugin?: string;
      readonly key?: string;
      readonly requestId: string;
      readonly meta: CliGlobalMeta;
    }
  /** `session/prompt`, optionally steered in now and/or followed until the turn ends. */
  | {
      readonly kind: "send";
      readonly call: CliCallStep;
      readonly session: string;
      readonly now: boolean;
      readonly files?: readonly string[];
      readonly wait?: CliWaitPlan;
      readonly meta: CliGlobalMeta;
    }
  /** `session/create`, optionally followed until the first turn ends. */
  | { readonly kind: "create"; readonly call: CliCallStep; readonly wait: CliWaitPlan; readonly meta: CliGlobalMeta }
  /** One `session/close` per session, reported together. */
  | { readonly kind: "close"; readonly calls: readonly CliCloseStep[]; readonly meta: CliGlobalMeta }
  /** Wait until each session's current turn ends. */
  | { readonly kind: "wait"; readonly sessions: readonly string[]; readonly any: boolean; readonly timeoutSeconds: number; readonly meta: CliGlobalMeta }
  /** Pause or resume every scheduled task by the domain's own switch. */
  | { readonly kind: "pause_all"; readonly paused: boolean; readonly meta: CliGlobalMeta }
  | { readonly kind: "error"; readonly message: string; readonly exitCode: 2 };

export function errorAction(message: string): CliAction {
  return { kind: "error", message, exitCode: 2 };
}
