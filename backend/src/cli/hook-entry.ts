// The command checks its launch environment before loading the forwarding path.
import { existsSync, statSync } from "node:fs";
import { readHookEnvironment } from "../shared/env.js";
import { isNamedPipePath } from "../shared/node-socket.js";

type Target = NonNullable<ReturnType<typeof readHookEnvironment>>;

async function send(name: string, target: Target): Promise<void> {
  const { createBunUnixTransport } = await import("../platform/socket.js");
  const connection = await createBunUnixTransport().connect(target.socketPath);
  try {
    const { forwardHook, hookSocketIo } = await import("./hook.js");
    await forwardHook(name, target, hookSocketIo(connection));
  } finally {
    connection.close();
  }
}

function endpointExists(path: string): boolean {
  // Named pipes are not files: `statSync` does not see them on Windows, `existsSync` does.
  if (isNamedPipePath(path)) return existsSync(path);
  return statSync(path, { throwIfNoEntry: false })?.isSocket() === true;
}

export async function runSessionHook(
  rest: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
  forward = send,
  hasSocket = endpointExists,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (rest.length !== 1 || !rest[0]) return;
  try {
    const session = readHookEnvironment(env, platform);
    if (!session || !hasSocket(session.socketPath)) return;
    await forward(rest[0], session);
  } catch {
    // A hook must always release the agent, including on a broken pipe or a failed module load.
  }
}
