import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PORT } from "@cove/backend/release";
import fixture from "../fixtures/default.json" with { type: "json" };
import { MOCK_DEFAULTS, MockHub } from "../src/index.js";

const cli = [process.execPath, "--conditions=source", join(import.meta.dir, "../src/cli.ts")];

test("help and fixtures advertise the dedicated mock hub address", () => {
  expect(MOCK_DEFAULTS.port).not.toBe(DEFAULT_PORT);
  const addrs = [`${MOCK_DEFAULTS.host}:${MOCK_DEFAULTS.port}`];
  expect(new MockHub().state.domain.addrs).toEqual(addrs);
  expect(fixture.domain.addrs).toEqual(addrs);
  const help = Bun.spawnSync([...cli, "--help"]);
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).toContain(`Port to listen on (default: ${MOCK_DEFAULTS.port})`);
});

test("the CLI keeps pairing material out of the terminal and removes its private file on shutdown", async () => {
  const child = Bun.spawn([...cli, "--port", "0", "--http"], { stdout: "pipe", stderr: "pipe" });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let path = "";
  try {
    while (!path) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Mock hub stopped before reporting its credentials file");
      output += decoder.decode(value, { stream: true });
      path = /credentials: +(.+)\n/.exec(output)?.[1] ?? "";
    }
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const credentials = JSON.parse(readFileSync(path, "utf8"));
    expect(credentials.connect).toStartWith("cove://connect?");
    expect(credentials.connect).toContain(MOCK_DEFAULTS.pairingCode);
    expect(credentials.pairing_code).toBe(MOCK_DEFAULTS.pairingCode);
    expect(credentials.dev_token).toBe(MOCK_DEFAULTS.defaultToken);
  } finally {
    child.kill("SIGTERM");
    await child.exited;
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    output += decoder.decode(value, { stream: true });
  }
  output += decoder.decode();
  output += await new Response(child.stderr).text();
  expect(child.exitCode).toBe(0);
  expect(output).not.toContain("cove://connect");
  expect(output).not.toContain(MOCK_DEFAULTS.pairingCode);
  expect(output).not.toContain(MOCK_DEFAULTS.defaultToken);
  expect(existsSync(path)).toBe(false);
});
