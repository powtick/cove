// Adapter for the real development mock. Only fixture data and an in-memory ABP transport are supplied here.
import { InitializeResultSchema, isJsonObject, parseJson, utf8Decode } from "@agent-bridge/protocol";
import { encodeRpc, FrameDecoder, FrameKind, request } from "@agent-bridge/wire";
import { HelloResultSchema, TOPICS } from "@cove/backend/ops";

import { type ContractPeer, type ContractTarget, readResult, rpc } from "../../../backend/test/contract/case.js";
import { operations } from "../../../backend/test/contract/cases.js";
import { type Actor, ids, now, path } from "../../../backend/test/contract/fixtures.js";
import { hello, initialize } from "../../../backend/test/contract/gateway.js";
import type { ContractRegistration } from "../../../backend/test/contract/suite.js";
import { topicNames } from "../../../backend/test/contract/topic-fixtures.js";
import { MockHub } from "../src/index.js";
import { fakeToken, seedActors, seedMock } from "./contract-fixture.js";

function open(hub: MockHub, actor: Actor): ContractPeer {
  if (!Object.hasOwn(seedActors, actor)) throw new Error(`the mock doesn't support ${actor} as a wire caller`);
  const auth = hub.authenticate(new Request("https://contract.invalid/abp", { headers: { Authorization: `Bearer ${fakeToken(actor)}` } }));
  if (!auth.ok) throw new Error(`mock rejected the fixture credential for ${actor}`);
  const decoder = new FrameDecoder();
  const messages: unknown[] = [];
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const connId = hub.openClient(auth.cred, {
    send(bytes) {
      const decoded = decoder.push(bytes);
      if (decoded.error) throw new Error(`mock returned bad framing: ${decoded.error.kind}`);
      for (const frame of decoded.frames) {
        if (frame.kind !== FrameKind.Rpc) continue;
        const parsed = parseJson(utf8Decode(frame.payload));
        if (!parsed.ok || !isJsonObject(parsed.value)) throw new Error("mock returned a non-object RPC frame");
        if (typeof parsed.value.id === "number") {
          const pending = waiting.get(parsed.value.id);
          if (pending === undefined) throw new Error("mock returned an unsolicited reply");
          waiting.delete(parsed.value.id);
          pending.resolve(parsed.value);
        } else messages.push(parsed.value);
      }
    },
    close() {
      for (const pending of waiting.values()) pending.reject(new Error("mock closed the connection before a response"));
      waiting.clear();
    },
  });
  if (actor === "owner" && !hub.state.fsWatches.has(ids.watch)) {
    hub.state.fsWatches.set(ids.watch, { watch: ids.watch, conn: connId, session: ids.session, path: path.file });
  }
  return {
    exchange(packet) {
      return new Promise((resolve, reject) => {
        waiting.set(packet.id, { resolve, reject });
        hub.onClientBytes(connId, encodeRpc(request(packet.id, packet.method, packet.params)));
      });
    },
    drain: () => messages.splice(0),
    close: async () => hub.closeClient(connId),
  };
}

export default {
  name: "development mock",
  scope: {
    actors: ["owner", "owner_second", "other", "recipient", "phone"],
    operations,
    unavailableVariants: ["launch_fails_in_untouched_worktree", "launch_fails_in_touched_worktree"],
    topics: topicNames.filter((topic) => "initial" in TOPICS[topic]),
    topicClientUpdates: ["worktrees"],
    topicSnapshots: ["device_resources"],
    gateway: "handshake",
    acceptance: [
      "public_http",
      "pairing_backoff",
      "revoked_abp",
      "revoked_notify",
      "upload_resume",
      "session_search",
      "service_secrets",
      "removed_service",
      "file_versions",
      "task_preview",
      "running_task",
    ],
  },
  async start(seed): Promise<ContractTarget> {
    let nowMs = Date.parse(now);
    const hub = new MockHub({ now: () => nowMs });
    seedMock(hub.state, seed);
    const connections: ContractPeer[] = [];
    return {
      async http(request) {
        const route = new URL(request.url).pathname;
        if (route === "/abp" || route === "/notify") {
          const auth = hub.authenticate(request);
          if (!auth.ok) return auth.response;
          if (route === "/notify") return hub.createNotifyResponse(auth.cred);
          throw new Error("a successful HTTP upgrade must use the in-memory ABP transport");
        }
        return hub.handleHttp(request);
      },
      async advance(at) {
        nowMs = at;
      },
      credential: async (actor) => fakeToken(actor),
      async open(actor, mode) {
        const connection = open(hub, actor);
        connections.push(connection);
        if (mode !== "raw") {
          const call = rpc(connection);
          readResult(await call("initialize", initialize), InitializeResultSchema);
          readResult(await call("_cove/hello", hello), HelloResultSchema);
        }
        return connection;
      },
      async close() {
        await Promise.all(connections.map((connection) => connection.close()));
      },
    };
  },
} satisfies ContractRegistration;
