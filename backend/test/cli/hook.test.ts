import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { forwardHook } from "../../src/cli/hook.js";
import { runSessionHook } from "../../src/cli/hook-entry.js";
import { posixHost } from "../support/platform.js";

const session = { session: "s1", socketPath: "/tmp/fixture/cli.sock" };

describe("global hook command", () => {
  test("the CLI dispatches a single agent with a session id and no credential variables", async () => {
    const markers = { ABP_SESSION_ID: session.session, COVE_NODE_DIR: "/tmp/fixture" };
    const calls: unknown[] = [];
    const forward = async (...args: [string, NonNullable<Parameters<typeof forwardHook>[1]>]) => {
      calls.push(args);
    };
    await runSessionHook(["claude-code"], { HC_TERMINAL_ID: "t1", COVE_NODE_DIR: "/tmp/fixture" }, forward, () => true, "linux");
    await runSessionHook(["claude-code"], { HC_TERMINAL_ID: "t1", HOME: "/fixture/home" }, forward, () => false, "linux");
    await runSessionHook(["claude-code"], { ...markers, ABP_SESSION_ID: "" }, forward);
    await runSessionHook(["claude-code"], markers, forward, () => true, "linux");
    for (const args of [[], [""], ["claude-code", "Stop"]]) await runSessionHook(args, markers, forward, () => true, "linux");
    expect(calls).toEqual([
      ["claude-code", { terminal: "t1", socketPath: session.socketPath }],
      ["claude-code", session],
    ]);
  });

  test("unrelated invocations and invalid arguments skip socket checks", async () => {
    let checked = 0;
    const check = () => {
      checked++;
      return false;
    };
    await runSessionHook(["codex"], {}, undefined, check, "linux");
    await runSessionHook(["codex"], { ABP_SESSION_ID: "", HC_TERMINAL_ID: "", COVE_NODE_DIR: "/fixture" }, undefined, check, "linux");
    await runSessionHook(["codex", "Stop"], { ABP_SESSION_ID: "s" }, undefined, check, "linux");
    expect(checked).toBe(0);
  });

  test.skipIf(!posixHost)("manual terminal hooks follow the home socket link, with explicit node directory taking precedence", async () => {
    const home = await mkdtemp(join(tmpdir(), "cove-hook-"));
    const custom = join(home, ".cove-test", "node");
    const socket = join(custom, "cli.sock");
    try {
      await mkdir(join(home, ".cove"));
      await mkdir(custom, { recursive: true });
      await symlink(socket, join(home, ".cove", "hook.sock"));
      const calls: unknown[] = [];
      const forward = async (...args: [string, NonNullable<Parameters<typeof forwardHook>[1]>]) => {
        calls.push(args);
      };
      const env = { HOME: home, HC_TERMINAL_ID: "t1" };
      await runSessionHook(["codex"], env, forward, () => true, "linux");
      await runSessionHook(["codex"], { ...env, ABP_SESSION_ID: "s", COVE_NODE_DIR: home }, forward, () => true, "linux");
      expect(calls).toEqual([
        ["codex", { terminal: "t1", socketPath: socket }],
        ["codex", { session: "s", socketPath: join(home, "cli.sock") }],
      ]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test.skipIf(!posixHost)("only an absent hook socket link selects the default node", async () => {
    const home = await mkdtemp(join(tmpdir(), "cove-hook-"));
    const link = join(home, ".cove", "hook.sock");
    const fallback = join(home, ".cove", "node", "cli.sock");
    const custom = join(home, ".cove-test", "node", "cli.sock");
    const checked: string[] = [];
    const env = { HOME: home, HC_TERMINAL_ID: "t1" };
    const run = () =>
      runSessionHook(
        ["codex"],
        env,
        undefined,
        (path) => {
          checked.push(path);
          return false;
        },
        "linux",
      );
    try {
      await mkdir(join(home, ".cove"));
      await run();
      await writeFile(link, "user data");
      await run();
      await rm(link);
      await symlink("relative/cli.sock", link);
      await run();
      await rm(link);
      await symlink(custom, link);
      await run();
      expect(checked).toEqual([fallback, custom]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("an unrelated or offline hook exits silently with stdin still open", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cove-hook-"));
    const entry = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
    const run = async (env: Record<string, string>) => {
      const child = Bun.spawn([process.execPath, "--conditions=source", entry, "hook", "claude-code"], {
        env: { HOME: dir, ...env },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      try {
        expect(await child.exited).toBe(0);
        expect(await new Response(child.stdout).text()).toBe("");
        expect(await new Response(child.stderr).text()).toBe("");
      } finally {
        child.stdin.end();
        child.kill();
      }
    };
    try {
      await run({});
      const env = { HC_TERMINAL_ID: "t1", COVE_NODE_DIR: dir };
      await run(env);
      await writeFile(join(dir, "cli.sock"), "");
      await run(env);
      let forwarded = false;
      await runSessionHook(["codex"], env, async () => {
        forwarded = true;
      });
      expect(forwarded).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  for (const [agent, event, replyStatus, timeout, output] of [
    ["claude-code", { hook_event_name: "SessionEnd", session_id: "a" }, 200, 1000, ""],
    ["claude-code", { hook_event_name: "PermissionRequest", session_id: "a" }, 200, 599000, "decision"],
    ["claude-code", { hook_event_name: "PermissionRequest", session_id: "a" }, 403, 599000, ""],
    ["codex", { hook_event_name: "PermissionRequest" }, 200, 4000, ""],
    ["agy", { hookEventName: "PreToolUse" }, 200, 29000, "decision"],
    ["agy", { hookEventName: "PostToolUse" }, 200, 29000, ""],
    ["agy", { hookEventName: "PreToolUse" }, 0, 29000, ""],
  ] as const) {
    test(`${agent} ${JSON.stringify(event)} response ${replyStatus}`, async () => {
      const body = JSON.stringify(event);
      const writes: string[] = [];
      const calls: unknown[] = [];
      await forwardHook(agent, session, {
        read: async () => body,
        relay: async (env, agentName, sent, ms) => {
          calls.push([env, agentName, sent, ms]);
          if (replyStatus === 0) throw new Error("ECONNREFUSED");
          return { status: replyStatus, body: "decision" };
        },
        write: (bytes) => {
          writes.push(bytes.toString());
        },
      });
      expect(calls).toEqual([[session, agent, body, timeout]]);
      expect(writes).toEqual(output ? [output] : []);
    });
  }
});
