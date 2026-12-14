// End to end: `bun run dev echo` without the command line. The fake echo
// agent runs in a real PTY, the bridge is wired the way the dev tool wires
// it, and a real ClientEngine talks to it over the WebSocket.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Item, SessionSnapshot } from "@agent-bridge/protocol";

import { findAgent } from "../src/agents.js";
import { type LiveRun, startLive, type UserTerminal } from "../src/live.js";
import { STORE_FILE } from "../src/store/open.js";
import { connect, Waiter } from "./ws-client.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for the user's terminal: keeps what the agent showed. */
function fakeTerminal(waiter: Waiter) {
  const shown: Uint8Array[] = [];
  const terminal: UserTerminal = {
    size: () => ({ cols: 100, rows: 30 }),
    write(bytes) {
      shown.push(bytes);
      waiter.poke();
    },
    onInput: () => () => undefined,
    onResize: () => () => undefined,
    setRaw: () => undefined,
  };
  return { terminal, text: () => Buffer.concat(shown).toString("utf8") };
}

const agentText = (snapshot: SessionSnapshot | undefined) => (snapshot?.items ?? []).filter((i: Item) => i.actor.kind === "agent" && i.body.type === "agent_message").map((i) => i.fallback);

const SECRET = `secret-${crypto.randomUUID()}`;
let run: LiveRun | undefined;
afterAll(async () => {
  await run?.stop();
});

test("echo end to end: PTY, hooks, record file, OSC, screen, store and a WebSocket client", async () => {
  const waiter = new Waiter();
  const root = mkdtempSync(join(tmpdir(), "abp-dev-e2e-"));
  dirs.push(root);
  const user = fakeTerminal(waiter);
  run = await startLive({
    agent: findAgent("echo")!,
    cwd: root,
    args: [],
    host: "127.0.0.1",
    port: 0,
    runsRoot: join(root, "runs"),
    terminal: user.terminal,
    tickMs: 50,
    secretEnv: { ABP_DEV_TEST_SECRET: SECRET },
  });
  const session = run.session;
  const client = await connect(run.server.url, waiter);

  await client.call({ method: "initialize", params: { protocol_versions: ["draft"], client: { name: "e2e" } } });
  const subscribed = (await client.call({ method: "session/subscribe", params: { session, terminal: true } })) as { mode: string; snapshot: SessionSnapshot; terminal?: { writable: boolean } };
  expect(subscribed.snapshot.session.agent.id).toBe("echo");
  expect(subscribed.terminal?.writable).toBe(true);
  await waiter.until("the agent to be idle", () => client.engine.session(session)?.session.state.activity === "idle");

  // One turn, typed by the bridge's step machine into the PTY, delivered with its ext.
  const receipt = (await client.call({ method: "session/prompt", params: { session, input_id: "in-1", parts: [{ type: "text", text: "hello" }], ext: { _e2e: 1 } } })) as { state: string };
  expect(receipt.state).toBe("sending");
  await waiter.until("the answer", () => {
    const s = client.engine.session(session);
    return agentText(s).includes("echo: hello") && s?.session.state.activity === "idle";
  });
  const after = client.engine.session(session)!;
  const message = after.items.find((i) => i.body.type === "user_message");
  expect([message?.fallback, (message?.body as { input_id?: string } | undefined)?.input_id, message?.ext]).toEqual(["hello", "in-1", { _e2e: 1 }]);
  expect(after.turns.at(-1)?.status).toBe("completed");
  expect(after.session.title).toBe("Echo");

  // The terminal plane reached the client, and the user's own terminal.
  await waiter.until("terminal frames", () => Buffer.concat(client.terminal).toString("utf8").includes("echo: hello"));
  expect(user.text()).toContain("echo: hello");
  // The bridge answered the OSC 7501 probe, so the user's terminal never saw it.
  expect(user.text()).not.toContain("\x1b]7501;?");

  // An interrupted turn.
  await client.call({ method: "session/prompt", params: { session, input_id: "in-2", parts: [{ type: "text", text: "sleep 30" }] } });
  await waiter.until("the turn to run", () => client.engine.session(session)?.session.state.activity === "working");
  await client.call({ method: "session/interrupt", params: { session } });
  await waiter.until("the interruption", () => {
    const s = client.engine.session(session);
    return s?.turns.at(-1)?.status === "interrupted" && s.session.state.activity === "idle";
  });

  // What the store has.
  await run.bridge.idle();
  const raw = await run.store.readRaw(session);
  const labels = (channel: string) => raw.filter((r) => r.channel === channel).map((r) => r.label);
  expect(labels("hook")).toEqual(["SessionStart", "UserPromptSubmit", "Stop", "UserPromptSubmit", "Stop"]);
  expect(labels("osc")).toEqual(expect.arrayContaining(["idle", "working", "done"]));
  expect(labels("input")).toEqual(expect.arrayContaining(["prompt", "interrupt"]));
  const events = await run.store.readEvents(session, 1);
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  expect((await run.store.readTerm(session)).length).toBeGreaterThan(1);
  expect(existsSync(join(run.runDir, STORE_FILE))).toBe(true);
  expect(existsSync(join(run.runDir, "meta.json"))).toBe(true);

  client.close();
  await run.stop();
  expect(await run.exited).not.toBeUndefined();
  const closed = await run.store.readEvents(session, 1);
  const presence = closed.flatMap((e) => (e.event.type === "session_updated" ? [(e.event as { patch: { state?: { presence?: string } } }).patch.state?.presence] : [])).filter((p) => p !== undefined);
  expect(presence.at(-1)).toBe("exited");

  // Values from the local agent environment file are written nowhere.
  const files = readdirSync(run.runDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  expect(files.length).toBeGreaterThan(3);
  for (const f of files) expect(readFileSync(join(f.parentPath, f.name), "utf8")).not.toContain(SECRET);
});
