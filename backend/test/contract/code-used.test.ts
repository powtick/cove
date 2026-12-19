import { expect, test } from "bun:test";
import { isJsonObject } from "@agent-bridge/protocol";
import { CLIENT_ROUTES, NODE_ROUTES, OPS, opMethod } from "../../src/ops/index.js";
import { useDatabaseTemplate } from "../db/database.js";
import { type ContractPeer, type ContractTarget, expectError, readResult, rpc } from "./case.js";
import { ids, standard } from "./fixtures.js";
import { pairing } from "./http.js";
import { hubDatabaseTemplate } from "./hub-database.js";
import { hubTarget } from "./hub-target.js";
import { withTarget } from "./suite.js";

const hub = hubTarget(useDatabaseTemplate(hubDatabaseTemplate));
const issueClient = opMethod("client/create_pairing");
const issueNode = opMethod("node/create_join");
const request = { request_id: ids.request };
const second = { request_id: ids.secondRequest };
const node = { hostname: "New node", node_version: "9.0.0", platform: "linux", arch: "x64", os_version: "fixture", install: "direct" };

function consumed(peer: ContractPeer) {
  return peer.drain().filter((frame) => isJsonObject(frame) && frame.method === opMethod("code/used"));
}

function post(target: ContractTarget, path: string, body: object) {
  return target.http!(new Request(`https://contract.invalid${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

async function status(call: ReturnType<typeof rpc>, params = request) {
  return readResult(await call(opMethod("request/get"), params), OPS["request/get"].result);
}

test("only the issuer learns which pairing succeeded, including a re-pair on an existing device", async () => {
  await withTarget(hub, standard, async (target) => {
    const owner = await target.open("owner");
    const sameClient = await target.open("owner");
    const other = await target.open("phone");
    const raw = await target.open("owner", "raw");
    const call = rpc(owner);
    const phone = rpc(other);
    const { code } = readResult(await call(issueClient, request), OPS["client/create_pairing"].result);
    readResult(await call(issueClient, second), OPS["client/create_pairing"].result);
    readResult(await phone(issueNode, request), OPS["node/create_join"].result);
    expect((await post(target, "/auth/pair", pairing)).ok).toBe(false);
    expect((await post(target, "/node/join", { ...node, token: code })).ok).toBe(false);
    expect(consumed(owner)).toEqual([]);
    const paired = await post(target, "/auth/pair", { ...pairing, code });
    const body = await paired.json();
    expect(body).toEqual(CLIENT_ROUTES["POST /auth/pair"].response.parse(body));
    expect(body).toMatchObject({ device_id: ids.personalDevice, client_id: ids.ownerSecondClient });
    for (const peer of [owner, sameClient]) {
      expect(consumed(peer)).toEqual([{ jsonrpc: "2.0", method: opMethod("code/used"), params: { kind: "client", ...request } }]);
    }
    expect(consumed(other)).toEqual([]);
    expect(consumed(raw)).toEqual([]);
    expect((await post(target, "/auth/pair", { ...pairing, code })).ok).toBe(false);
    expect(consumed(owner)).toEqual([]);
    expect(await status(call)).toEqual({ state: "done", op: issueClient, code_used: true });
    expect(await status(call, second)).toEqual({ state: "done", op: issueClient, code_used: false });
    expect(await status(phone)).toEqual({ state: "done", op: issueNode, code_used: false });
    expectError(await phone(opMethod("request/get"), second), "not_found");
    expectError(await call(issueClient, request), "result_unknown");
  });
});

test("one successful node join produces one private signal, distinct from pairing or replay", async () => {
  await withTarget(hub, standard, async (target) => {
    const owner = await target.open("owner");
    const other = await target.open("other");
    const call = rpc(owner);
    const { token, windows_command } = readResult(await call(issueNode, request), OPS["node/create_join"].result);
    expect(windows_command).toContain("/install.ps1");
    expect(windows_command).not.toContain(token);
    const installer = await target.http!(new Request("https://contract.invalid/install.ps1"));
    expect(installer.status).toBe(200);
    expect(installer.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await installer.text()).toContain("/windows-x64");
    const join = () => post(target, "/node/join", { ...node, token });
    const attempts = await Promise.all([join(), join()]);
    expect(attempts.filter((r) => r.ok)).toHaveLength(1);
    const body = await attempts.find((r) => r.ok)!.json();
    expect(body).toEqual(NODE_ROUTES["POST /node/join"].response.parse(body));
    expect(consumed(owner)).toEqual([{ jsonrpc: "2.0", method: opMethod("code/used"), params: { kind: "node", ...request } }]);
    expect(consumed(other)).toEqual([]);
    expect(await status(call)).toEqual({ state: "done", op: issueNode, code_used: true });
    expectError(await call(issueNode, request), "result_unknown");
  });
});

test("request/get recovers both consumptions across disconnect and restart without replaying secrets", async () => {
  await withTarget(hub, standard, async (target) => {
    const peer = await target.open("owner");
    const call = rpc(peer);
    const { code, expires_at } = readResult(await call(issueClient, request), OPS["client/create_pairing"].result);
    const { token } = readResult(await call(issueNode, second), OPS["node/create_join"].result);
    await peer.close();
    await target.restartHub!();
    expect((await post(target, "/auth/pair", { ...pairing, code })).ok).toBe(true);
    expect((await post(target, "/node/join", { ...node, token })).ok).toBe(true);
    await target.restartHub!();
    const next = await target.open("owner");
    const lookup = rpc(next);
    expect(consumed(next)).toEqual([]);
    expect(await status(lookup)).toEqual({ state: "done", op: issueClient, code_used: true });
    expect(await status(lookup, second)).toEqual({ state: "done", op: issueNode, code_used: true });
    await target.advance!(Date.parse(expires_at));
    expect(await status(lookup)).toEqual({ state: "done", op: issueClient });
    expect(await status(lookup, second)).toEqual({ state: "done", op: issueNode });
  });
});
