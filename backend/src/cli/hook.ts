import { writeFileSync } from "node:fs";
import { resolveAgentAlias } from "../ops/agents.js";
import type { UnixLineConnection } from "../platform/socket.js";
import { AGENT_HOOKS, hookRule } from "../shared/agent-hooks.js";
import { HOOK_MAX_BODY_BYTES, SECOND_MS } from "../shared/constants.js";
import type { readHookEnvironment } from "../shared/env.js";

import { CliSocketClient } from "./client.js";
import { sessionHint } from "./session-hint.js";

type Session = NonNullable<ReturnType<typeof readHookEnvironment>>;
export interface HookIo {
  read(): Promise<string | undefined>;
  relay(env: Session, agent: string, body: string, timeoutMs: number): Promise<{ status: number; body: string; topic_hint?: string | undefined } | undefined>;
  write(body: string): void;
}

export function hookSocketIo(connection: UnixLineConnection): HookIo {
  return {
    read: readStdin,
    relay(env, agent, body, timeoutMs) {
      const client = new CliSocketClient({ socketPath: env.socketPath, timeoutMs });
      const target = env.session === undefined ? { terminal: env.terminal } : { session_id: env.session };
      return client.hook({ ...target, hook_pid: process.pid, agent, body }, connection);
    },
    write: (body) => writeFileSync(1, body),
  };
}

async function readStdin(): Promise<string | undefined> {
  if (process.stdin.isTTY) return undefined;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > HOOK_MAX_BODY_BYTES) return undefined;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

export async function forwardHook(name: string, env: ReturnType<typeof readHookEnvironment>, io: HookIo): Promise<void> {
  if (!env) return;
  try {
    const agent = resolveAgentAlias(name);
    if (!AGENT_HOOKS.has(agent)) return;
    const body = await io.read();
    if (!body) return;
    const rule = hookRule(agent, body);
    if (!rule) return;
    const reply = await io.relay(env, agent, body, Math.max(1, rule.timeout_s - 1) * SECOND_MS);
    if (!reply || reply.status < 200 || reply.status >= 300) return;
    // An agent the node only found in a terminal has no session number: what it would send out would not be its own.
    const answer = rule.blocking ? reply.body : env.session === undefined ? undefined : sessionHint(agent, rule.event, body, reply.topic_hint);
    if (answer) io.write(answer);
  } catch {
    // The agent continues locally on a refused connection, expired deadline, or failed pipe.
  }
}
