// The picker joins persistent device status to the selected host's live ABP launch settings.
import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isJsonObject, METHODS, NOTIFICATIONS, utf8Encode } from "@agent-bridge/protocol";
import { AGENT_CATALOG } from "../../src/node/agents/catalog.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { DEFAULT_AGENT_ADAPTERS } from "../../src/shared/agent-adapters.js";
import { fakeHerdrCoreHost } from "../hub/admin/single-machine-host.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { readResult } from "./case.js";
import { ids } from "./fixtures.js";

test("each device exposes the installed-agent order and its own model and effort on the matching host", async () => {
  const f = await RealHubNodeFixture.create();
  const hc = fakeHerdrCoreHost(f.clock, f.scheduler);
  try {
    await mkdir(join(f.homeDir, ".claude"), { recursive: true });
    await writeFile(join(f.homeDir, ".claude", "settings.json"), JSON.stringify({ model: "opus", effortLevel: "high" }));
    await f.startHub();
    const project = join(f.homeDir, "project");
    await mkdir(project);
    const node = await f.startNode({
      adapters: DEFAULT_AGENT_ADAPTERS,
      catalog: AGENT_CATALOG,
      configure: async (runtime) => {
        await runtime.repos.register(project, "added", ids.plainWorkspace);
      },
      wrapTerminalHost: () => hc.host,
      runner: {
        async exec(binary, args) {
          if (binary === "claude" && args[0] === "auth") return { exitCode: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }), stderr: "" };
          if (binary === "agy" && args[0] === "--version") return { exitCode: 0, stdout: "1.5.30", stderr: "" };
          if (binary === "claude" || binary === "agy") return { exitCode: 0, stdout: args[0] === "--version" ? "1.0.0" : "", stderr: "" };
          return { exitCode: 127, stdout: "", stderr: "", notFound: true };
        },
      },
    });
    await f.waitForLinks(node);
    await f.wire.settled();
    const client = await f.openOwner();
    try {
      const { device } = readResult(await client.call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result);
      expect(device.node?.agents.map((a) => a.agent)).toEqual(["claude-code", "codex", "agy", "shell"]);
      expect(device.node?.agents.map((a) => [a.installed, a.login.state]).slice(0, 3)).toEqual([
        [true, "ok"],
        [false, "unknown"],
        [true, "ok"],
      ]);
      expect(device.node).toHaveProperty("host_id", ids.personalHost);
      const { hosts } = readResult(await client.call("hosts/list", {}), METHODS["hosts/list"].result);
      const host = hosts.find((h) => h.host.id === ids.personalHost);
      expect(host?.host.name).toBe(device.name);
      expect(host?.capabilities?.["bridge.lifecycle@1"]).toMatchObject({
        agents: expect.arrayContaining([
          expect.objectContaining({
            id: "claude-code",
            config: expect.arrayContaining([
              expect.objectContaining({ id: "model", value: "opus", value_source: "launch" }),
              expect.objectContaining({ id: "effort", value: "high", value_source: "launch" }),
            ]),
          }),
        ]),
      });
      const created = readResult(
        await client.call(opMethod("session/create"), { request_id: "auto-model", agent: "claude-code", device: ids.personalDevice, place: { workspace: ids.plainWorkspace } }),
        OPS["session/create"].result,
      );
      expect(created.session.config?.map((c) => c.id)).not.toContain("model");
      await node.bridge.onSessionHook(created.session.id, utf8Encode(JSON.stringify({ session_id: "native", hook_event_name: "SessionStart", model: "native-model", effort: { level: "max" } })));
      await node.bridge.idle();
      await f.wire.settled();
      const updated = readResult(await client.call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result);
      expect(updated.device.node?.agents[0]).toEqual(device.node?.agents[0]);

      async function renameAndCheckHost(version: number, name: string) {
        const renamed = readResult(await client.call(opMethod("device/rename"), { device: device.id, version, name }), OPS["device/rename"].result);
        const refreshed = readResult(await client.call("hosts/list", {}), METHODS["hosts/list"].result);
        expect(refreshed.hosts.find((h) => h.host.id === ids.personalHost)?.host.name).toBe(name);
        return renamed.device;
      }
      const online = await renameAndCheckHost(device.version, "Studio");
      expect(online.node?.online).toBe(true);
      client.peer.drain();
      node.control.stop();
      await f.wire.settled();
      await f.hub.idle();
      const changes = client.peer.drain().flatMap((message) => (isJsonObject(message) && message.method === "hosts/changed" ? [NOTIFICATIONS["hosts/changed"].parse(message.params).host] : []));
      expect(changes.find((entry) => entry.host.id === ids.personalHost && entry.status === "unreachable")).toMatchObject({
        host: { id: ids.personalHost, name: online.name },
        hosted: true,
      });
      const offline = await renameAndCheckHost(online.version, "Offline Studio");
      expect(offline.node?.online).toBe(false);
    } finally {
      await client.peer.close();
    }
  } finally {
    await f.close();
    hc.dispose();
  }
});
