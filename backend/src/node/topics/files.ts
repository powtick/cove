// One file operation retains its additional root constraint through every asynchronous policy recheck.
import { AsyncLocalStorage } from "node:async_hooks";
import { join, resolve } from "node:path";
import { isJsonObject, type JsonValue } from "@agent-bridge/protocol";
import type { PathPolicy } from "../fs/policy.js";
import { isPathWithin } from "../fs/policy-rules.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { plainDirectory } from "./tree.js";

const scope = new AsyncLocalStorage<string>();
export const scopedDirectory = () => scope.getStore();
export function outsideHome(path: string) {
  const root = scopedDirectory();
  return !!root && !isPathWithin(path, root);
}

export async function inHome(policy: PathPolicy, topic: string, params: JsonValue, op: string, run: () => Promise<OpCallOutcome>): Promise<OpCallOutcome> {
  const root = join(await policy.canonicalHomeDir(), ".cove", "topics", topic);
  const denied = { ok: false, error: { name: "path_denied", retryable: false } } as const;
  try {
    await plainDirectory(root);
  } catch {
    return denied;
  }
  return scope.run(root, async () => {
    if (isJsonObject(params) && typeof params.path === "string") {
      if (outsideHome(resolve(params.path)) || (await policy.isDenied(params.path))) return denied;
      if (op === "fs/trash" && resolve(params.path) === root) return denied;
    }
    return run();
  });
}
