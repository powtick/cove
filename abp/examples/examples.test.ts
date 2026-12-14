import { expect, test } from "bun:test";
import { MemoryStore } from "@agent-bridge/conformance";
import { utf8Encode } from "@agent-bridge/protocol";

import { follow } from "./client.js";
import { HOOKS, launchCommand, onPtyStarted, startBridge } from "./product.js";

test("the README examples work together", async () => {
  const pushed: string[] = [];
  let phone: ReturnType<typeof follow> | undefined;
  const bridge = startBridge({
    store: new MemoryStore(),
    fs: { read: async () => undefined, write: async () => undefined },
    terminals: { write: () => undefined, resize: () => undefined },
    clients: { send: (_conn, bytes) => phone!.received(bytes), close: () => undefined },
    now: () => Date.UTC(2026, 0, 1),
    newId: () => "019b7a3c-0000-7000-8000-000000000001",
    push: (title) => pushed.push(title),
  });

  const sessionId = "019b7a3c-0000-7000-8000-000000000001";
  const launch = launchCommand(sessionId);
  expect(launch.ok && launch.value.program).toBe("claude");
  expect(launch.ok && launch.value.args).toEqual(["--session-id", sessionId]);

  await onPtyStarted(bridge, sessionId, "2.1.0");
  await bridge.onClientConnected("phone");
  const rendered: string[] = [];
  phone = follow(
    sessionId,
    { write: (bytes) => void bridge.onClientBytes("phone", bytes) },
    {
      render: (s) => rendered.push(`${s.session.state.presence}/${s.session.agent.support}`),
      terminal: () => undefined,
    },
  );
  await bridge.idle();
  // Claude Code 2.1.0 is not a tested version yet: bridged, read-only.
  expect(rendered).toEqual(["live/untested"]);
  expect(phone.engine.terminalChannel(sessionId)).toBe(1);
  expect(phone.steer("hello")).toBe(false);

  const response = await bridge.onHookHttp({
    headers: { "x-abp-token": HOOKS.token, "x-abp-agent": "claude-code", "x-abp-session": sessionId },
    body: utf8Encode(JSON.stringify({ hook_event_name: "Stop", session_id: sessionId })),
  });
  expect(response.status).toBe(200);
  expect(pushed).toEqual([]); // the stub decoder turns no hook into events yet
});
