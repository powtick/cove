import { afterEach, expect, spyOn, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";
import { approvalFiles } from "../../../src/hub/db/repos/plugin-approvals.js";
import { makeCard } from "../../../src/hub/modules/plugins/cards.js";
import { PluginLog } from "../../../src/hub/modules/plugins/log.js";
import { MAX_ATTACHMENTS_PER_MESSAGE, PLUGIN_APPROVAL_TTL_MS, PLUGIN_TOOL_TIMEOUT_MS } from "../../../src/shared/constants.js";
import { ids, standard } from "../../contract/fixtures.js";
import { clientSecret, nodeSecret, seedHub } from "../../contract/hub-fixture.js";
import { contractPlugins } from "../../contract/hub-plugins.js";
import { runTestApp } from "../support/app.js";
import { answered, obliging } from "./fake.js";
import { closeFixture, fixture, unpacked } from "./service-fixture.js";

afterEach(closeFixture);
const file = { type: "string", format: "file" };
const tool = { name: "send", title: "Send", description: "Send files", confirm: true, input_schema: { type: "object", properties: { copy: file, docs: { type: "array", items: file } } } };
const bytes = Buffer.from("%PDF-1.4\nsnapshot\0bytes");
const device = ids.personalDevice;
const actor = { kind: "agent" as const, device, session: ids.session };
function pathOf(params: JsonObject) {
  const args = params.arguments;
  if (!isJsonObject(args) || !Array.isArray(args.docs) || !isJsonObject(args.docs[0]) || typeof args.docs[0].path !== "string") throw Error("missing file");
  return args.docs[0].path;
}

async function setup(confirm = true) {
  const f = await fixture();
  await seedHub(f.db, standard);
  const app = await runTestApp(f.db, { clock: f.clock, newId: f.newId, scheduler: f.scheduler, plugins: { ...contractPlugins(f.root), spawn: f.fake.spawn } });
  const mod = app.plugins;
  if (!mod?.approvals) throw Error("no approvals");
  const gate = mod.approvals;
  const calls: JsonObject[] = [];
  f.fake.behaviour = obliging((method, params) => {
    if (method === "tools/preview") return answered({ title: "Send", verb: "Send", blocks: [{ kind: "text", text: "Hello" }] });
    if (method === "tools/call") calls.push(params);
    return answered({ content: [{ type: "text", text: "Sent" }] });
  });
  const installed = await mod.plugins.install(await unpacked({ login: false, tools: [{ ...tool, confirm }] }), "chat", null);
  if (!installed.ok) throw Error(installed.error);
  const announced = Promise.withResolvers<void>();
  spyOn(app.gateway.publisher, "inbox").mockImplementation(async () => announced.resolve());
  const request = async (path: string, token?: string, body?: Buffer, size = body?.length) => {
    const reply = await app.http.handle(
      new Request("https://test" + path, {
        ...(body && { method: "PUT", body: new Uint8Array(body) }),
        headers: { ...(token && { authorization: "Bearer " + token }), ...(size !== undefined && { "content-length": String(size) }) },
      }),
      "local",
    );
    if (reply.kind !== "response") throw Error("upgrade");
    return reply.response;
  };
  const upload = (batch = "test", body = bytes) => request("/node/files/uploads?name=report.png&transfer=" + batch, nodeSecret(device), body);
  const call = (transfer = "test") => app.gateway.calls.call(actor, "plugin/call_tool", { request_id: "send", plugin: installed.value, tool: "send", arguments: { docs: ["0"] }, transfer });
  return { ...f, app, gate, mod, upload, call, calls, request, announced, plugin: installed.value };
}

async function pending() {
  const f = await setup();
  const source = join(f.root, "original");
  await writeFile(source, bytes);
  const up = await f.upload("test", await readFile(source));
  expect(up.status).toBe(200);
  const result = f.call();
  await Promise.race([
    f.announced.promise,
    result.then((r) => {
      throw Error(JSON.stringify(r.outcome));
    }),
  ]);
  const [first] = await approvalFiles(f.db, f.clock.now());
  const id = String((await f.db.query("select id from plugin_approvals")).rows[0]?.id);
  const approval = await f.gate.get(id);
  if (!first || !approval.ok) throw Error("missing approval");
  const path = f.mod.inputs.file(first).path;
  const url = "/files/tool-" + first.ref;
  return { ...f, source, result, first, path, url, id, card: approval.value.result };
}

test("an omitted file is added from the upload. Only an authenticated client can read the frozen copy until the single decision", async () => {
  const f = await pending();
  try {
    await writeFile(f.source, "changed");
    await rm(f.source);
    expect(f.card.blocks.at(-1)).toMatchObject({ kind: "list", items: [{ text: "report.png", size: bytes.length, type: "application/pdf", file: "tool-" + f.first.ref }] });
    expect((await f.request(f.url)).ok).toBe(false);
    expect((await f.request(f.url, nodeSecret(device))).ok).toBe(false);
    expect((await f.request("/node" + f.url, nodeSecret(device))).ok).toBe(false);
    expect((await f.request("/files/" + f.first.digest, clientSecret("owner"))).ok).toBe(false);
    const response = await f.request(f.url, clientSecret("owner"));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    await f.mod.inputs.recover();
    expect(await readFile(f.path)).toEqual(bytes);
    expect(JSON.stringify((await f.db.query("select snapshot from plugin_approvals")).rows)).not.toContain(f.path);
    const answers = await Promise.all([true, true].map((allow) => f.gate.answer({ approval: f.id, allow })));
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect((await f.result).outcome).toMatchObject({ ok: true });
    expect(f.calls).toHaveLength(1);
    expect(pathOf(f.calls[0]!)).toBe(f.path);
    expect(await f.mod.inputs.store.partials()).toEqual([]);
    expect((await f.request(f.url, clientSecret("owner"))).ok).toBe(false);
    expect(JSON.stringify((await f.db.query("select * from requests where request_id='send'")).rows)).not.toContain("report.png");
  } finally {
    await f.app.close();
  }
});

test.each(["return", "expire", "closed", "removed", "changed", "missing"])("cleanup without executing on %s", async (reason) => {
  const f = await pending();
  try {
    if (reason === "expire") {
      f.advance(PLUGIN_APPROVAL_TTL_MS + 1);
      await f.gate.sweep(false);
    }
    if (reason === "closed") {
      await f.db.query("update sessions set archived_at=$1 where id=$2", [f.clock.now().toISOString(), ids.session]);
      expect((await f.request(f.url, clientSecret("owner"))).ok).toBe(false);
      expect((await f.gate.get(f.id)).ok).toBe(false);
      await f.gate.closed();
    }
    if (reason === "removed") {
      const res = await f.app.gateway.calls.call({ kind: "client", client: ids.ownerClient, device }, "plugin/remove", { plugin: f.plugin });
      expect(res.outcome).toMatchObject({ ok: true });
    }
    if (reason === "changed") await writeFile(f.path, Buffer.alloc(bytes.length));
    if (reason === "missing") await rm(f.path);
    if (["changed", "missing", "return"].includes(reason)) await f.gate.answer({ approval: f.id, allow: reason !== "return" });
    expect(await f.mod.inputs.store.partials()).toEqual([]);
    expect((await f.gate.get(f.id)).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
    await f.result;
  } finally {
    await f.app.close();
  }
});

test("direct calls, malformed input, cancelled and abandoned node uploads leave no files", async () => {
  const f = await setup(false);
  try {
    expect((await f.upload()).ok).toBe(true);
    expect(f.mod.inputs.take("other", "test")).toBeUndefined();
    expect((await f.call()).outcome).toMatchObject({ ok: true });
    expect(f.calls).toHaveLength(1);
    expect(await f.mod.inputs.store.partials()).toEqual([]);
    await f.upload("lost");
    await f.mod.inputs.recover();
    expect(await f.mod.inputs.store.partials()).toEqual([]);
    await f.upload("old");
    f.advance(PLUGIN_TOOL_TIMEOUT_MS + 1);
    await f.mod.inputs.prune();
    expect(await f.mod.inputs.store.partials()).toEqual([]);
    for (let i = 0; i < MAX_ATTACHMENTS_PER_MESSAGE; i++) expect((await f.upload("cancel")).ok).toBe(true);
    expect((await f.upload("cancel")).ok).toBe(false);
    await f.request("/node/files/uploads?discard=cancel", nodeSecret(device), Buffer.alloc(0));
    expect(await f.mod.inputs.store.partials()).toEqual([]);
    const tooLarge = (await f.app.uploads.maxBytes()) + 1;
    expect((await f.request("/node/files/uploads?transfer=big&name=big", nodeSecret(device), bytes, tooLarge)).ok).toBe(false);
    expect((await f.app.gateway.calls.call(actor, "plugin/call_tool", { request_id: "raw", plugin: f.plugin, tool: "send", arguments: { copy: "/etc/passwd" } })).outcome).toMatchObject({
      error: "invalid_arguments",
      data: { reason: expect.stringMatching(/file was not uploaded.*Cove.*upgraded.*cove plugin call.*reopen the session/i) },
    });
    expect(f.calls).toHaveLength(1);
  } finally {
    await f.app.close();
  }
});

test("plugins cannot label a different file, inject a path or put it in the log", () => {
  const path = "/tmp/with space/.calls/.uploads/" + "a".repeat(64);
  const files = [{ path, name: "real", size: 10, type: "text/plain", ref: "ref" }];
  const card = (file: string) => makeCard(tool, {}, { title: "Title", verb: "Go", blocks: [{ kind: "list", items: [{ text: "fake", note: "1 MB", file }] }] }, undefined, files);
  expect(() => card("/other")).toThrow("Unknown");
  expect(card(path).blocks).toEqual([{ kind: "list", items: [{ text: "real", size: 10, type: "text/plain", file: "tool-ref" }] }]);
  expect(() => makeCard(tool, {}, { title: "Send", verb: "Send", blocks: [{ kind: "text", text: "Open " + path }] }, undefined, files)).toThrow("file field");
  const both = [...files, { ...files[0]!, path: path + "2", name: "second", ref: "next" }];
  const list = (paths: string[]) => makeCard(tool, {}, { title: "Send", verb: "Send", blocks: [{ kind: "list", items: paths.map((file) => ({ file, text: "ignored" })) }] }, undefined, both);
  expect(() => list([path, path])).toThrow("repeated");
  expect(list([path]).blocks).toMatchObject([{ items: [{ file: "tool-ref" }] }, { items: [{ file: "tool-next" }] }]);
  expect(makeCard(tool, { copy: "0" }, undefined, undefined, files).blocks.at(-1)).toMatchObject({ kind: "list", items: [{ file: "tool-ref" }] });
  const log = new PluginLog(() => new Date(0));
  log.write("no file " + path);
  expect(log.lines[0]?.text).not.toContain(".calls");
});

test("replaying a request with fresh uploads cannot send again or substitute other bytes", async () => {
  const f = await setup(false);
  try {
    await f.upload();
    expect((await f.call()).outcome.ok).toBe(true);
    await f.upload("retry");
    expect((await f.call("retry")).outcome).toMatchObject({ ok: false, error: "result_unknown" });
    await f.upload("changed", Buffer.from("different"));
    expect((await f.call("changed")).outcome.ok).toBe(false);
    expect(f.calls).toHaveLength(1);
    expect(await f.mod.inputs.store.partials()).toEqual([]);
  } finally {
    await f.app.close();
  }
});

test("a preview referencing a different pending request is refused and only its own files are removed", async () => {
  const f = await pending();
  try {
    f.fake.behaviour = obliging(() => answered({ title: "Export", verb: "Send", blocks: [{ kind: "list", items: [{ file: f.path, text: "wrong" }] }] }));
    await f.upload("new");
    const second = await f.app.gateway.calls.call(actor, "plugin/call_tool", { request_id: "other", plugin: f.plugin, tool: "send", arguments: { docs: ["0"] }, transfer: "new" });
    expect(second.outcome).toMatchObject({ ok: true, value: { isError: true } });
    expect(await f.mod.inputs.store.partials()).toEqual([f.first.ref]);
    await f.gate.answer({ approval: f.id, allow: false });
    await f.result;
    expect(await f.mod.inputs.store.partials()).toEqual([]);
  } finally {
    await f.app.close();
  }
});
