// End to end: `bun run dev aggregate` without the command line. Two dev
// runs of the fake echo agent, each in a real PTY with its bridge on a
// WebSocket, behind one aggregator on a WebSocket of its own; a real
// ClientEngine talks to the aggregator only.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Item, SessionSnapshot, SessionSummary } from "@agent-bridge/protocol";
import { findAgent } from "../src/agents.js";
import { type AggregateRun, startAggregate } from "../src/aggregate.js";
import { type LiveRun, startLive, type UserTerminal } from "../src/live.js";
import { connect, Waiter } from "./ws-client.js";

const dirs: string[] = [];
const runs: LiveRun[] = [];
let hub: AggregateRun | undefined;
afterAll(async () => {
  await hub?.stop();
  for (const run of runs) await run.stop();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const quietTerminal = (): UserTerminal => ({
  size: () => ({ cols: 100, rows: 30 }),
  write: () => undefined,
  onInput: () => () => undefined,
  onResize: () => () => undefined,
  setRaw: () => undefined,
});

const agentText = (snapshot: SessionSnapshot | undefined) => (snapshot?.items ?? []).filter((i: Item) => i.body.type === "agent_message").map((i) => i.fallback);

test("two dev bridges behind one aggregator: a client sees both sessions, prompts either, and attaches to a terminal", async () => {
  const waiter = new Waiter();
  const root = mkdtempSync(join(tmpdir(), "abp-dev-aggregate-"));
  dirs.push(root);
  for (const name of ["one", "two"]) {
    const cwd = join(root, name);
    rmSync(cwd, { recursive: true, force: true });
    await Bun.write(join(cwd, ".keep"), "");
    runs.push(await startLive({ agent: findAgent("echo")!, cwd, args: [], host: "127.0.0.1", port: 0, runsRoot: join(root, `runs-${name}`), terminal: quietTerminal(), tickMs: 50 }));
  }
  hub = await startAggregate({ upstreams: runs.map((r) => r.server.url), host: "127.0.0.1", port: 0, tickMs: 50, mirror: join(root, "mirror.sqlite") });
  expect(new Set(hub.hosts.map((h) => h.host.id)).size).toBe(2);

  const client = await connect(hub.server.url, waiter);
  const init = (await client.call({ method: "initialize", params: { protocol_versions: ["draft"], client: { name: "e2e" } } })) as { capabilities: Record<string, unknown> };
  expect(Object.keys(init.capabilities)).toContain("bridge.hosts@1");
  // Both bridges' sessions, in one list.
  await client.call({ method: "sessions/list", params: {} });
  await client.call({ method: "sessions/watch", params: { watch: true } });
  await waiter.until("both sessions listed", () => client.engine.list().length === 2);
  const listed: SessionSummary[] = client.engine.list();
  expect(listed.map((s) => s.id).sort()).toEqual(runs.map((r) => r.session).sort());
  expect(listed.map((s) => s.host?.id).sort()).toEqual(hub.hosts.map((h) => h.host.id).sort());

  // A prompt to the second bridge's session, through the aggregator.
  const second = runs[1]!.session;
  await client.call({ method: "session/subscribe", params: { session: second } });
  await waiter.until("the agent to be idle", () => client.engine.session(second)?.session.state.activity === "idle");
  await client.call({ method: "session/prompt", params: { session: second, input_id: "in-1", parts: [{ type: "text", text: "hello two" }] } });
  await waiter.until("the answer", () => agentText(client.engine.session(second)).includes("echo: hello two"));

  // The first bridge's terminal, on the client's own channel.
  const first = runs[0]!.session;
  const subscribed = (await client.call({ method: "session/subscribe", params: { session: first, terminal: true } })) as { terminal?: { channel: number; writable: boolean } };
  expect(subscribed.terminal?.channel).toBe(1);
  expect(subscribed.terminal?.writable).toBe(true);
  await client.call({ method: "session/prompt", params: { session: first, input_id: "in-2", parts: [{ type: "text", text: "hello one" }] } });
  await waiter.until("terminal frames of the first bridge", () => Buffer.concat(client.terminal).toString("utf8").includes("echo: hello one"));
  expect(Buffer.concat(client.terminal).toString("utf8")).not.toContain("echo: hello two");

  const hosts = (await client.call({ method: "hosts/list", params: {} })) as { hosts: { status: string; mirror: boolean }[] };
  expect(hosts.hosts.map((h) => [h.status, h.mirror])).toEqual([
    ["connected", true],
    ["connected", true],
  ]);
  client.close();
});
