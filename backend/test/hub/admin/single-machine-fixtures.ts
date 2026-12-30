// Helpers for the single-machine suite: a git fixture, pinned HTTP calls to the hub's real listener, and readers for
// the session and notification streams. The suite itself is in single-machine.test.ts.
import { expect } from "bun:test";
import { mkdir } from "node:fs/promises";
import type { JsonObject } from "@agent-bridge/protocol";
import type { RunningHub } from "../../../src/hub/boot/start.js";
import type { NodeRuntime } from "../../../src/node/runtime.js";
import { ChangedParamsSchema, CLIENT_ROUTES, CoveSessionSchema, type NOTIFY_EVENTS, opMethod, parseConnectLink } from "../../../src/ops/index.js";
import { pinnedGet, pinnedRequest } from "../../../src/platform/hub-tls.js";
import { createBunCommandRunner } from "../../../src/platform/process.js";
import { NODE_TICK_INTERVAL_MS } from "../../../src/shared/constants.js";
import { now } from "../../contract/fixtures.js";
import type { FakeScheduler } from "../../node/helpers.js";

export const runner = createBunCommandRunner();
export const gitEnv = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Cove Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Cove Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: now,
  GIT_COMMITTER_DATE: now,
};

export async function initRepo(dir: string): Promise<void> {
  await mkdir(dir);
  for (const args of [
    ["init", "-b", "main"],
    ["commit", "--allow-empty", "-m", "fixture"],
  ]) {
    const out = await runner.exec("git", args, { cwd: dir, env: gitEnv });
    expect(out.exitCode, out.stderr).toBe(0);
  }
}

export function changedSession(message: JsonObject, session: string) {
  if (message.method !== opMethod("changed")) return undefined;
  const change = ChangedParamsSchema.parse(message.params);
  if (change.topic !== "sessions" || !("upserts" in change)) return undefined;
  return change.upserts?.map((item) => CoveSessionSchema.parse(item).summary).find((summary) => summary.id === session);
}

export async function unauthorized(hub: RunningHub, token: string) {
  const { fingerprint, addrs } = hub.hub;
  return pinnedGet({ url: new URL("https://" + addrs[0] + "/abp"), fingerprint, headers: { Authorization: "Bearer " + token, Connection: "close" } }, (req) => {
    return new Promise<{ status: number | undefined; body: unknown }>((resolve, reject) => {
      req.on("error", reject);
      req.on("response", (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (bytes: Buffer) => chunks.push(bytes));
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
          } catch (error) {
            reject(error);
          }
        });
      });
      req.end();
    });
  });
}

/** `POST /auth/pair` on the hub's real TLS listener, pinned to the fingerprint in the link. */
export async function pairOverHttp(link: string, client: JsonObject): Promise<{ credential: string; client_id: string; device_id: string }> {
  const parsed = parseConnectLink(link);
  if (!parsed.ok || parsed.target.code === undefined) throw new Error("not a pairing link");
  const { fingerprint, addrs, code } = parsed.target;
  const url = new URL("https://" + (addrs[0] ?? "") + "/auth/pair");
  return pinnedRequest("POST", { url, fingerprint, headers: { "content-type": "application/json" } }, (req) => {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("error", reject);
      req.on("response", (res) => {
        res.on("data", (bytes: Buffer) => chunks.push(bytes));
        res.on("error", reject);
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode !== 200) return reject(new Error(`pairing refused with ${res.statusCode}: ${text}`));
          try {
            resolve(CLIENT_ROUTES["POST /auth/pair"].response.parse(JSON.parse(text)));
          } catch (error) {
            reject(error);
          }
        });
      });
      req.end(JSON.stringify({ code, client }));
    });
  });
}

export async function cleanupFixture(disposers: readonly (() => void | Promise<void>)[]): Promise<void> {
  const failures: unknown[] = [];
  for (const dispose of disposers) {
    try {
      await dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "single-machine fixture cleanup failed");
}

export async function publishSummaries(node: NodeRuntime, scheduler: FakeScheduler): Promise<void> {
  await node.bridge.idle();
  // One node tick releases coalesced summaries. The store link answers the read after all preceding writes commit.
  await scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
  await node.bridge.idle();
  await node.store.listSummaries({ limit: 1 });
}

export async function notifyStream(hub: RunningHub, credential: string) {
  const result = await hub.app.http.handle(new Request("https://hub.test/notify", { headers: { authorization: "Bearer " + credential } }), "local");
  if (result.kind !== "response" || !result.response.body) throw new Error("missing notification stream");
  expect(result.response.status).toBe(200);
  const reader = result.response.body.getReader();
  return {
    [Symbol.asyncDispose]: () => reader.cancel(),
    async read(event: keyof typeof NOTIFY_EVENTS) {
      const { value } = await reader.read();
      const [name, data] = new TextDecoder().decode(value).split("\n");
      expect(name).toBe("event: " + event);
      return JSON.parse((data ?? "").slice("data: ".length));
    },
  };
}
