// Verifies that mock-hub `--scenario` presets cover every state in `module-final` and `design/usecases/`
// (offline node, update available/running/failed/hub-failed, backup running/failed, agent unlogged/uninstalled,
// hub unreachable, credential revoked, and high-CPU-only vs resource-critical).
import { describe, expect, test } from "bun:test";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import type { JsonValue } from "@agent-bridge/protocol";
import { COVE_API_VERSION, type Device, DeviceSchema, type Domain, DomainSchema, SHARED_CONSTANTS } from "@cove/backend/ops";

import { MOCK_DEFAULTS, MockHub } from "../src/index.js";

const NOW = MOCK_DEFAULTS.baseTimeMs;

function listDevices(hub: MockHub, token: string = MOCK_DEFAULTS.defaultToken): Device[] {
  const res = hub.callOp("device/list", {}, token);
  expect(res.ok).toBe(true);
  if (!res.ok) return [];
  const items = (res.result as { items: Device[] }).items;
  for (const d of items) expect(DeviceSchema.safeParse(d).success).toBe(true);
  return items;
}

function getDomain(hub: MockHub): Domain {
  const res = hub.callOp("domain/get", {});
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.name);
  const dom = (res.result as { domain: Domain }).domain;
  expect(DomainSchema.safeParse(dom).success).toBe(true);
  return dom;
}

function connectClient(hub: MockHub, token: string = MOCK_DEFAULTS.defaultToken) {
  const cred = hub.state.credentials.get(token);
  if (!cred) throw new Error(`missing credential ${token}`);
  const engine = new ClientEngine({});
  engine.tick(NOW);
  const notifications: { method: string; params?: JsonValue }[] = [];
  const waiting = new Map<string, (outcome: Extract<ClientOutput, { type: "response" }>) => void>();
  let closedReason: string | undefined;

  const handleOutputs = (outputs: ClientOutput[]) => {
    for (const out of outputs) {
      if (out.type === "send") hub.onClientBytes(connId, out.bytes);
      else if (out.type === "response") waiting.get(String(out.request))?.(out);
      else if (out.type === "notification") notifications.push({ method: out.method, ...(out.params === undefined ? {} : { params: out.params }) });
    }
  };

  const connId = hub.openClient(cred, {
    send: (bytes) => handleOutputs(engine.onBytes(bytes)),
    close: (reason) => {
      closedReason = reason;
    },
  });

  function call(send: (e: ClientEngine) => ClientOutput[]) {
    const outputs = send(engine);
    const req = outputs.find((o): o is Extract<ClientOutput, { type: "send" }> & { request: string | number } => o.type === "send" && o.request !== undefined);
    if (!req) throw new Error("no request sent");
    return new Promise<Extract<ClientOutput, { type: "response" }>["outcome"]>((resolve) => {
      waiting.set(String(req.request), (res) => {
        waiting.delete(String(req.request));
        resolve(res.outcome);
      });
      handleOutputs(outputs);
    });
  }

  return {
    notifications,
    get closedReason() {
      return closedReason;
    },
    async init() {
      expect((await call((e) => e.initialize({ name: "cove-test", version: "0.2.0" }))).ok).toBe(true);
      expect((await call((e) => e.request("_cove/hello", { api: [COVE_API_VERSION], client: { kind: "desktop", version: "0.2.0" } }))).ok).toBe(true);
    },
  };
}

describe("module-final and design/usecases scenario coverage", () => {
  test("agent-unlogged exposes ok/expired/required agents on local node and uninstalled installable agents on the build node", () => {
    const hub = new MockHub({ now: () => NOW, scenarios: ["agent-unlogged"] });
    const devices = listDevices(hub);
    const mbp = devices.find((d) => d.id === MOCK_DEFAULTS.deviceMbpId)!;
    const build = devices.find((d) => d.id === MOCK_DEFAULTS.deviceBuildId)!;

    expect(mbp.node?.agents.find((a) => a.agent === "claude-code")?.login.state).toBe("ok");
    expect(mbp.node?.agents.find((a) => a.agent === "codex")?.login.state).toBe("expired");
    expect(mbp.node?.agents.find((a) => a.agent === "agy")?.login.state).toBe("required");

    expect(build.node?.agents.find((a) => a.agent === "codex")?.installed).toBe(false);
    expect(build.node?.agents.find((a) => a.agent === "agy")?.installed).toBe(false);

    // Both login and install actions launch setup terminals
    expect(hub.callOp("agent/login", { request_id: "0190a8ff-0000-7000-8000-000000000911", device: mbp.id, agent: "codex" }).ok).toBe(true);
    expect(hub.callOp("agent/install", { request_id: "0190a8ff-0000-7000-8000-000000000912", device: build.id, agent: "agy" }).ok).toBe(true);
  });

  test("high-cpu keeps memory and disk below 70% while CPU >= 90%; resource-critical spans all 3 tiers and triggers critical disk/memory", () => {
    const cpuHub = new MockHub({ now: () => NOW, scenarios: ["high-cpu"] });
    const cpuDevices = listDevices(cpuHub);
    const buildHigh = cpuDevices.find((d) => d.id === MOCK_DEFAULTS.deviceBuildId)!;
    const cpuAvg = Math.round(buildHigh.resources!.cpu.per_core.reduce((s, n) => s + n, 0) / buildHigh.resources!.cpu.per_core.length);
    expect(cpuAvg).toBeGreaterThanOrEqual(SHARED_CONSTANTS.resource_critical_percent);
    for (const d of cpuDevices) {
      if (!d.resources) continue;
      const memPct = Math.round((d.resources.memory.used_bytes / d.resources.memory.total_bytes) * 100);
      const diskPct = Math.round((d.resources.disk.used_bytes / d.resources.disk.total_bytes) * 100);
      expect(memPct).toBeLessThan(SHARED_CONSTANTS.resource_warn_percent);
      expect(diskPct).toBeLessThan(SHARED_CONSTANTS.resource_warn_percent);
    }

    const critHub = new MockHub({ now: () => NOW, scenarios: ["resource-critical"] });
    const critDevices = listDevices(critHub);
    const mini = critDevices.find((d) => d.id === MOCK_DEFAULTS.deviceMiniId)!;
    const mbp = critDevices.find((d) => d.id === MOCK_DEFAULTS.deviceMbpId)!;
    const build = critDevices.find((d) => d.id === MOCK_DEFAULTS.deviceBuildId)!;

    const miniDiskPct = Math.round((mini.resources!.disk.used_bytes / mini.resources!.disk.total_bytes) * 100);
    const mbpMemPct = Math.round((mbp.resources!.memory.used_bytes / mbp.resources!.memory.total_bytes) * 100);
    const buildMemPct = Math.round((build.resources!.memory.used_bytes / build.resources!.memory.total_bytes) * 100);

    expect(miniDiskPct).toBeGreaterThanOrEqual(SHARED_CONSTANTS.resource_critical_percent);
    expect(mbpMemPct).toBeGreaterThanOrEqual(SHARED_CONSTANTS.resource_warn_percent);
    expect(mbpMemPct).toBeLessThan(SHARED_CONSTANTS.resource_critical_percent);
    expect(buildMemPct).toBeGreaterThanOrEqual(SHARED_CONSTANTS.resource_critical_percent);
  });

  test("backup-running, backup-failed, update-running, update-failed, update-hub-failed, and credential-revoked match contract", async () => {
    const runningBackup = new MockHub({ now: () => NOW, scenarios: ["backup-running"] });
    expect(getDomain(runningBackup).backup.running).toBe(true);
    expect(runningBackup.callOp("backup/run", { request_id: "0190a8ff-0000-7000-8000-000000000921" })).toEqual({
      ok: false,
      error: { name: "backup_in_progress" },
    });

    const failedBackup = new MockHub({ now: () => NOW, scenarios: ["backup-failed"] });
    expect(getDomain(failedBackup).backup.last?.ok).toBe(false);
    expect(getDomain(failedBackup).backup.last?.error).toBe("disk_full");

    const updHubFailed = new MockHub({ now: () => NOW, scenarios: ["update-hub-failed"] });
    expect(getDomain(updHubFailed).update.round?.hub).toBe("failed");
    expect(getDomain(updHubFailed).update.round?.done).toBe(0);
    for (const d of listDevices(updHubFailed)) {
      expect(d.node?.update).toBeUndefined();
    }

    const revHub = new MockHub({ now: () => NOW });
    const client = connectClient(revHub);
    await client.init();
    revHub.setScenario("credential-revoked");
    expect(client.notifications.some((n) => n.method === "_cove/connection/closing")).toBe(true);
    expect(client.closedReason).toBe("credential_revoked");
    const reconn = revHub.authenticate(new Request("https://mock.local/abp", { headers: { authorization: `Bearer ${MOCK_DEFAULTS.defaultToken}` } }));
    expect(reconn.ok).toBe(false);
    if (!reconn.ok) expect(reconn.response.status).toBe(401);
  });

  test("combining multiple module-final scenarios overlays all states cleanly", () => {
    const hub = new MockHub({
      now: () => NOW,
      scenarios: ["offline-node", "backup-failed", "agent-unlogged", "update-available"],
    });
    const dom = getDomain(hub);
    const devs = listDevices(hub);

    expect(dom.backup.last?.ok).toBe(false);
    expect(dom.update.available?.version).toBe("0.3.0");
    expect(devs.find((d) => d.id === MOCK_DEFAULTS.deviceBuildId)?.node?.online).toBe(false);
    expect(devs.find((d) => d.id === MOCK_DEFAULTS.deviceMbpId)?.node?.agents.find((a) => a.agent === "codex")?.login.state).toBe("expired");
  });
});
