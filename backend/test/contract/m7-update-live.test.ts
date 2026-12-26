// Real gateway, node control, release HTTP route and NodeUpdater, with a fake clock and signed in-memory releases.
import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OPS, opMethod } from "../../src/ops/index.js";
import { generateEd25519KeyPair, signEd25519 } from "../../src/platform/crypto.js";
import { noopLogger } from "../../src/shared/log.js";
import type { ReleaseFile } from "../../src/shared/release.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { readResult } from "./case.js";
import { ids } from "./fixtures.js";
import { HUB_VERSION } from "./hub-fixture.js";
import { changes, watch } from "./topics.js";

const next = "9.1.0";

test("all-device update gates nodes on a healthy hub, reports failure and retry, and catches up a previously offline node", async () => {
  const f = await RealHubNodeFixture.create();
  const key = generateEd25519KeyPair();
  const bytes = new TextEncoder().encode("signed node fixture");
  const signature = signEd25519(bytes, key.privateKeyPem);
  const update = {
    availableUpdate: () => ({ version: next }),
    releases: { readFile: async (file: ReleaseFile) => (file.version === next && file.file !== "cove.sshsig" ? (file.file === "cove" ? bytes : signature) : undefined) },
    releasePublicKeyPem: key.publicKeyPem,
    upgradeHub: async () => ({ ok: true as const }),
  };
  const bin = join(f.homeDir, "cove");
  let probeOk = false;
  const swapped = Promise.withResolvers<void>();
  const nodeOptions = {
    update: {
      selfBin: bin,
      releasePublicKeyPem: key.publicKeyPem,
      releasePlatform: "macos" as const,
      releaseArch: "arm64" as const,
      probeUpdateBinary: async () => ({ ok: probeOk }),
      onRestartForUpdate: async () => swapped.resolve(),
    },
    httpClient: {
      download: async ({ url }: { url: string }) => {
        const res = await f.http(new Request(url));
        return { ok: res.ok, status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
      },
    },
  };
  const round = async () => {
    const { outcome } = await f.hub.gateway.calls.call({ kind: "client", client: ids.ownerClient, device: ids.personalDevice }, "domain/get", {});
    if (!outcome.ok) throw new Error(outcome.error);
    return OPS["domain/get"].result.parse(outcome.value).domain.update.round;
  };
  try {
    await f.startHub(undefined, { update });
    await writeFile(bin, "original node fixture");
    const node = await f.startNode(nodeOptions);
    await f.waitForLinks(node);
    let client = await f.openOwner();
    await watch(client, "domain");
    const start = readResult(await client.call(opMethod("update/start"), { request_id: "m7-start", version: next }), OPS["update/start"].result);
    expect(start.round).toMatchObject({ state: "running", hub: "updating", total: 1 });
    expect(changes(client.peer, "domain").length).toBeGreaterThan(0);
    expect(f.wire.down.some((frame) => frame.type === "update")).toBe(false);
    await node.stop();
    await client.peer.close();
    await f.stopHub();

    // The launcher selected the old executable after the trial failed readiness.
    await f.startHub(undefined, { update });
    expect(await round()).toMatchObject({ state: "failed", hub: "failed", done: 0 });
    const old = await f.startNode(nodeOptions);
    await f.waitForLinks(old);
    expect(f.wire.down.some((frame) => frame.type === "update")).toBe(false);
    client = await f.openOwner();
    readResult(await client.call(opMethod("update/retry"), { request_id: "m7-hub-retry" }), OPS["update/retry"].result);
    await old.stop();
    await client.peer.close();
    await f.stopHub();

    await f.startHub(undefined, { version: next, update });
    client = await f.openOwner();
    await watch(client, "domain");
    const behind = await f.startNode(nodeOptions);
    await f.wire.waitFor(() => f.wire.up.some((m) => m.type === "update_status" && m.state === "failed"));
    await f.wire.settled();
    expect(await round()).toMatchObject({ state: "failed", hub: "done", failed: 1 });
    expect(await readFile(bin, "utf8")).toBe("original node fixture");
    probeOk = true;
    const retry = readResult(await client.call(opMethod("update/retry"), { request_id: "m7-node-retry" }), OPS["update/retry"].result);
    expect(retry.round.hub).toBeUndefined();
    await swapped.promise;
    await behind.stop();
    expect(await readFile(bin)).toEqual(Buffer.from(bytes));
    const upgraded = await f.startNode({ ...nodeOptions, version: next });
    await f.waitForLinks(upgraded);
    await f.wire.settled();
    expect(await round()).toMatchObject({ id: retry.round.id, state: "done", done: 1, total: 1 });
    expect(changes(client.peer, "domain").length).toBeGreaterThan(0);

    const late = Promise.withResolvers<void>();
    const offlineBin = join(f.homeDir, "offline-cove");
    await writeFile(offlineBin, HUB_VERSION);
    await f.startNode({
      ...nodeOptions,
      identity: { device: ids.linuxDevice, host: ids.linuxHost },
      update: { ...nodeOptions.update, selfBin: offlineBin, onRestartForUpdate: async () => late.resolve() },
    });
    await late.promise;
    expect(f.wire.down.filter((m) => m.type === "update").at(-1)).not.toHaveProperty("round");
    expect(await readFile(offlineBin)).toEqual(Buffer.from(bytes));
    expect(await round()).toMatchObject({ id: retry.round.id, total: 1 });
    await client.peer.close();
  } finally {
    await f.close();
  }
});

test("an unexpected hub upgrade error closes the round after the call was answered, and is logged without its text", async () => {
  const fixture = await RealHubNodeFixture.create();
  try {
    const errors: unknown[] = [];
    await fixture.startHub(
      { ...noopLogger, error: (event, fields) => errors.push({ event, ...fields }) },
      {
        update: {
          availableUpdate: () => ({ version: next }),
          upgradeHub: async () => {
            throw new Error("unexpected trial I/O");
          },
        },
      },
    );
    const caller = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;
    const started = await fixture.hub.gateway.calls.call(caller, "update/start", { request_id: "broken-trial", version: next });
    expect(started.outcome).toMatchObject({ ok: true, value: { round: { state: "running", hub: "updating" } } });
    await fixture.hub.gateway.applyEffects(started.effects);
    await fixture.hub.gateway.upgraded();
    expect(errors).toContainEqual({ event: "hub_upgrade_failed", code: "internal_error" });
    expect(JSON.stringify(errors)).not.toContain("unexpected trial I/O");
    const targets = await fixture.db.query("select t.state, t.error_name, u.state as round_state from update_targets t join updates u on u.id = t.update_id where t.role = 'hub'");
    expect(targets.rows).toEqual([{ state: "failed", error_name: "internal", round_state: "failed" }]);
    expect(fixture.wire.down.some((frame) => frame.type === "update")).toBe(false);
  } finally {
    await fixture.close();
  }
});
