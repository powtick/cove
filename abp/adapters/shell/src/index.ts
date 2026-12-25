/**
 * Shell: a plain terminal without an agent (10.15). It has the terminal
 * plane and bridge metadata: clients attach, type, resize and take control
 * under the same rules as any session, the local user goes first, slow
 * clients are paused and redrawn. There are no turns, items, interactions
 * or pending inputs; every semantic capability is withheld as
 * `not_supported_by_agent`, and the activity stays `unknown`.
 *
 * `session/create { agent: "shell" }` starts a login shell (`-l`). Which
 * one is the product's choice, passed in the launch request, first found
 * wins:
 *
 * 1. the `shell` launch setting (`LaunchRequest.config.shell`), an
 *    executable path or name;
 * 2. `SHELL` in the environment the product passes (`LaunchRequest.env`);
 * 3. otherwise `/bin/sh`.
 *
 * Nothing is expanded: the program is run as given, never through a shell
 * that would read `$SHELL` itself. It cannot be resumed: a new shell is a
 * new session.
 *
 * With the `command` launch setting the shell runs that one command (`-c`)
 * and ends with it; its exit code is the session's (`Session.exit`).
 */

import { defineAgent, type LaunchRequest, nullDecoder } from "@agent-bridge/adapter";
import { ok } from "@agent-bridge/protocol";

/** Version of the (empty) decoder. */
export const DECODER_VERSION = "1.0.0";

/** The shell started when the launch request names none. */
const DEFAULT_SHELL = "/bin/sh";

/** The shell a launch request asks for: its `shell` setting, else `SHELL` in its environment, else {@link DEFAULT_SHELL}. */
function shellProgram(request: LaunchRequest): string {
  const named = [request.config?.shell, request.env?.SHELL].find((value) => value !== undefined && value.trim() !== "");
  return named ?? DEFAULT_SHELL;
}

/** A login shell to type into, or one that runs the `command` launch setting and ends. */
function shellArgs(request: LaunchRequest): string[] {
  const command = request.config?.command;
  return ["-l", ...(command === undefined ? [] : ["-c", command]), ...(request.args ?? [])];
}

export const shell = defineAgent({
  id: "shell",
  name: "Shell",
  manifest: {},
  capabilities: {
    "session.meta@1": { requires: [] },
    "terminal.view@1": { requires: ["terminal.read"] },
    "terminal.input@1": { requires: ["terminal.write"] },
  },
  forms: {
    terminal: {
      // A shell's version does not matter: nothing is narrowed for it.
      version: { from: "none" },
      sources: {},
      decoder: () => nullDecoder(DECODER_VERSION),
      input: {},
      launch: (request) => ok({ program: shellProgram(request), args: shellArgs(request), env: { ...request.env } }),
      terminal: { answer: {} },
    },
  },
});

export default shell;
