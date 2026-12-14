// The command checks its launch environment before loading the forwarding path.
import { statSync } from "node:fs";
import { readHookEnvironment } from "../shared/env.js";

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

function isSocket(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isSocket() === true;
}

export async function runSessionHook(rest: readonly string[], env?: Readonly<Record<string, string | undefined>>, forward = send, hasSocket = isSocket): Promise<void> {
  if (rest.length !== 1 || !rest[0]) return;
  try {
    const session = readHookEnvironment(env);
    if (!session || !hasSocket(session.socketPath)) return;
    await forward(rest[0], session);
  } catch {
    // A hook must always release the agent, including on a broken pipe or a failed module load.
  }
}
