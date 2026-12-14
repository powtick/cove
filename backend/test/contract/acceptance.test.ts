import { expect, test } from "bun:test";

import { CLIENT_ROUTES, OPS } from "../../src/ops/index.js";
import { taskRules } from "./flows.js";
import { eventReader, pairing } from "./http.js";

test("acceptance fixtures use the HTTP pairing body and all six task rule types", () => {
  expect(CLIENT_ROUTES["POST /auth/pair"].request.safeParse(pairing).success).toBe(true);
  expect(new Set(taskRules.map(([rule]) => rule.kind)).size).toBe(6);
  for (const [rule] of taskRules) expect(OPS["task/preview"].params.safeParse({ rule, timezone: "UTC", count: 1 }).success).toBe(true);
});

test("the notification reader accepts SSE frames split across bytes", async () => {
  const e = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of [": comment\r\n\r\nevent: sy", 'nc\r\ndata: {"i', 'tems":[]}\r\n', "\r\n"]) controller.enqueue(e.encode(part));
      controller.close();
    },
  });
  const reader = stream.getReader();
  try {
    expect(await eventReader(reader)()).toEqual({ event: "sync", data: { items: [] } });
  } finally {
    await reader.cancel();
  }
});
