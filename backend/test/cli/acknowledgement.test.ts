import { expect, test } from "bun:test";
import { CliSocketClient } from "../../src/cli/client.js";
import { FakeClock, FakeScheduler, FakeUnixTransport } from "../node/helpers.js";

test("losing a dispatched letter's socket reply returns its ID and an unknown outcome", async () => {
  const transport = new FakeUnixTransport();
  const socketPath = "/node/cli.sock";
  const server = await transport.listen(socketPath, (conn) => conn.onLine(() => conn.close()));
  const cli = new CliSocketClient({ transport, socketPath, scheduler: new FakeScheduler(new FakeClock()) });
  try {
    expect(await cli.call({ op: "session/prompt", params: { session: "peer", input_id: "peer:r1", parts: [{ type: "text", text: "check" }] } })).toMatchObject({
      ok: false,
      error: { name: "result_unknown", request_id: "peer:r1" },
    });
  } finally {
    await server.stop();
  }
});

test.each(["create", "resume"])("retrying %s with the emitted request id preserves its first input", async (command) => {
  const { parseCliArgs } = await import("../../src/cli/parse.js");
  let count = 0;
  const opts = { resolveCwd: () => "/project", generateRequestId: () => "generated-" + ++count };
  const args = command === "create" ? [command, "task", "--agent", "codex", "--title", "Review"] : [command, "peer", "task"];
  const first = parseCliArgs(args, opts);
  if (command === "create") expect(first).toMatchObject({ params: { title: "Review" } });
  expect(parseCliArgs([...args, "--request-id", "generated-1"], opts)).toEqual(first);
});
