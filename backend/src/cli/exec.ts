// `cove exec --env-file <path> -- <program> [args...]`: the launch wrapper a terminal manager records
// instead of the long-term keys. It reads the 0600 file our launcher wrote, sets those variables, and
// replaces itself with the agent on POSIX (Windows starts the agent with inherited handles and waits),
// so the terminal manager only ever sees this one process.

import { execProcess } from "../platform/process.js";
import { readJsonFile } from "../shared/json-file.js";
import { scrubEnv } from "../shared/launch-env.js";
import { LaunchEnvFileSchema } from "../shared/schemas/launch.js";

const USAGE = "usage: cove exec --env-file <path> -- <program> [args...]";

export interface ExecCommandDeps {
  readonly writeErr?: (text: string) => void;
  /** Replaces the process; tests pass a recorder. */
  readonly exec?: (program: string, args: readonly string[], env: Readonly<Record<string, string>>) => number | Promise<number>;
}

/** Reads the environment file and runs the program as this process. */
export async function runExecCommand(args: readonly string[], inheritedEnv: Readonly<Record<string, string>>, deps: ExecCommandDeps = {}): Promise<number> {
  const writeErr = deps.writeErr ?? ((text: string) => process.stderr.write(text));
  const separator = args.indexOf("--");
  const flag = args.indexOf("--env-file");
  if (separator < 0 || flag < 0 || flag + 1 >= separator) {
    writeErr(`${USAGE}\n`);
    return 2;
  }
  const envFile = args[flag + 1];
  const program = args[separator + 1];
  if (envFile === undefined || envFile.length === 0 || program === undefined || program.length === 0) {
    writeErr(`${USAGE}\n`);
    return 2;
  }
  const loaded = await readJsonFile(envFile, LaunchEnvFileSchema);
  if (!loaded.ok) {
    writeErr(loaded.kind === "invalid" ? "cove exec: invalid environment file\n" : "cove exec: cannot read environment file\n");
    return 2;
  }
  try {
    return await (deps.exec ?? execProcess)(program, args.slice(separator + 2), { ...scrubEnv(inheritedEnv, loaded.value.scrub, process.platform), ...loaded.value.env });
  } catch {
    writeErr("cove exec: could not start program\n");
    return 1;
  }
}
