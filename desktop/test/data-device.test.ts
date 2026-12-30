import { describe, expect, test } from "bun:test";
import { FrameDecoder } from "@agent-bridge/wire";
import { PROVIDER_EXAMPLES } from "@cove/backend/ops";
import { MOCK_DEFAULTS, type ScenarioName } from "@cove/mock-hub";
import { forModel, modelForm, providerForm } from "../../design/fixtures/providers.js";
import settingsJson from "../../design/fixtures/settings.json";
import { classifyAttachmentPart } from "../src/renderer/src/data/attachments-ops";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { configPills } from "../src/renderer/src/data/config-pills";
import { createSessionOp } from "../src/renderer/src/data/create-ops";
import {
  removeNodeOp,
  renameDeviceOp,
  renameDomainOp,
  revokeClientOp,
  runBackupOp,
  setDomainLogoOp,
  updateBackupSettingsOp,
  updateConnectionSettingsOp,
  updateDevicesOp,
} from "../src/renderer/src/data/device-ops";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { applyModelPick, launchSelection, menuItem, modelConfig, modelLabels, readMenu, sessionSelection, sessionSupportsImages, withSubscription } from "../src/renderer/src/data/model-menu";
import { type EditService, editService, providerRows, readModels } from "../src/renderer/src/data/model-ops";
import { sendPrompt, unknownRequestId } from "../src/renderer/src/data/session-actions";
import { type Round, UPDATED_MS, watchRounds } from "../src/renderer/src/data/update-rounds";

import { scoped, settingsOf } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

function seqIds() {
  let n = 0;
  return { next: () => `req-d3-${++n}` };
}

async function setup(scenarios: ScenarioName[] = []) {
  const wire = new MockWire(scenarios);
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await wire.settle();
    const out = await settled;
    if (!out.ok) throw out.error;
    return out.value;
  };
  return { wire, bridge, runtime, run, ids: seqIds() };
}

describe("D3 device_resources live toggle and M1 device/domain ops", () => {
  test("setResourcesLive switches device_resources watch live true/false and persists across reconnect", async () => {
    const h = await setup();
    const decoder = new FrameDecoder();
    const observedLive: (boolean | undefined)[] = [];
    const origOnBytes = h.wire.hub.onClientBytes.bind(h.wire.hub);
    h.wire.hub.onClientBytes = (connId, bytes) => {
      for (const frame of decoder.push(bytes).frames) {
        let msg: { method?: string; params?: { subscriptions?: { topic: string; live?: boolean }[] } };
        try {
          msg = JSON.parse(new TextDecoder().decode(frame.payload));
        } catch {
          continue;
        }
        if (msg.method === "_cove/watch") {
          for (const sub of msg.params?.subscriptions ?? []) {
            if (sub.topic === "device_resources") observedLive.push(sub.live);
          }
        }
      }
      return origOnBytes(connId, bytes);
    };

    await h.run(h.runtime.setResourcesLive(true));
    expect(observedLive).toEqual([true]);

    // Reconnect while still viewing the device screen: ready() re-subscribes with live: true.
    h.wire.drop();
    await h.wire.settle();
    h.wire.connect();
    await h.wire.settle();
    expect(observedLive).toEqual([true, true]);

    // Leave device screen: switches back to live: false (60 s background sampling).
    await h.run(h.runtime.setResourcesLive(false));
    expect(observedLive).toEqual([true, true, false]);
  });

  test("a failed release check preserves the available release and clears with the domain snapshot", async () => {
    const h = await setup();
    const hub = h.runtime.store.getState();
    const entry = hub.domains[HUB_ID];
    if (!entry?.data.domain) throw new Error("missing domain");
    const domain = structuredClone(entry.data.domain);
    domain.update = { available: { version: "1.2.0" }, checking: true, check_error: { name: "release_check_failed", reason: "not_found" } };
    const project = () => settingsOf({ ...hub, domains: { [HUB_ID]: { ...entry, data: { ...entry.data, domain } } } }, structuredClone(settingsJson.empty), "0.1.0").domains[HUB_ID];
    expect(project()).toMatchObject({ available: "1.2.0", check_failed: true, checking: true });
    delete domain.update.checking;
    expect(project()).toMatchObject({ available: "1.2.0", check_failed: true, checking: false });
    delete domain.update.check_error;
    expect(project()).toMatchObject({ available: "1.2.0", check_failed: false });
  });

  test("device/rename updates device name via push and rejects duplicate names", async () => {
    const h = await setup();
    const mbp = h.runtime.store.getState().domains[HUB_ID]?.data.devices[MOCK_DEFAULTS.deviceMbpId];
    if (!mbp) throw new Error("missing mbp device");

    const updated = await h.run(renameDeviceOp(h.runtime, HUB_ID, mbp.id, "Alex WorkBook"));
    expect(updated.name).toBe("Alex WorkBook");
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.devices[mbp.id]?.name).toBe("Alex WorkBook");

    const mini = h.runtime.store.getState().domains[HUB_ID]?.data.devices[MOCK_DEFAULTS.deviceMiniId];
    if (!mini) throw new Error("missing mini device");
    let takenErr: unknown;
    try {
      await h.run(renameDeviceOp(h.runtime, HUB_ID, mbp.id, mini.name));
    } catch (error) {
      takenErr = error;
    }
    expect(takenErr).toBeInstanceOf(CoveError);
    expect((takenErr as CoveError).name).toBe("name_taken");
  });

  test("domain/set_logo gives the domain a picture and takes it away, and a name too long is refused by the hub", async () => {
    const h = await setup();
    const logo = () => h.runtime.store.getState().domains[HUB_ID]?.data.domain?.logo;
    const ref = "ab".repeat(32);
    expect(h.runtime.store.getState().domains[HUB_ID]?.hello?.constants.domain_logo_max_bytes).toBeGreaterThan(0);
    expect((await h.run(setDomainLogoOp(h.runtime, HUB_ID, ref))).logo).toBe(ref);
    expect(logo()).toBe(ref);
    expect((await h.run(setDomainLogoOp(h.runtime, HUB_ID))).logo).toBeUndefined();
    expect(logo()).toBeUndefined();
    const refused = await h.run(renameDomainOp(h.runtime, HUB_ID, "公司开发测试环境二")).catch((error: unknown) => error);
    expect(refused).toMatchObject({ name: "name_too_long" });
  });

  test("domain/rename, domain/update_settings, and backup/run converge via domain topic push", async () => {
    const h = await setup();
    const renamed = await h.run(renameDomainOp(h.runtime, HUB_ID, "Home Studio"));
    expect(renamed.name).toBe("Home Studio");
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.domain?.name).toBe("Home Studio");

    const afterConn = await h.run(updateConnectionSettingsOp(h.runtime, HUB_ID, { attachment_max_bytes: 250 * 1024 * 1024 }));
    expect(afterConn.settings.connection.value.attachment_max_bytes).toBe(250 * 1024 * 1024);

    const afterBackupCfg = await h.run(updateBackupSettingsOp(h.runtime, HUB_ID, { auto: false, path: "/var/backups/cove", keep_daily: 14, keep_weekly: 8 }));
    expect(afterBackupCfg.settings.backup.value).toEqual({ auto: false, path: "/var/backups/cove", keep_daily: 14, keep_weekly: 8 });

    const ran = await h.run(runBackupOp(h.runtime, HUB_ID, { ids: h.ids }));
    expect(ran.ok).toBe(true);
    if (!ran.ok) throw new Error("expected backup ok");
    expect(ran.domain.backup.last?.ok).toBe(true);
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.domain?.backup.last?.ok).toBe(true);

    // Connection lost during backup/run yields unknown requestId (never auto-replayed).
    const inflight = runBackupOp(h.runtime, HUB_ID, { requestId: "req-backup-lost" });
    h.wire.drop();
    const lost = await inflight;
    expect(lost.ok).toBe(false);
    if (lost.ok) throw new Error("expected failed");
    expect(unknownRequestId(lost.error, lost.requestId)).toBe("req-backup-lost");
  });

  test("client/revoke removes another client and rejects revoking the current client", async () => {
    const h = await setup();
    const phoneBefore = h.runtime.store.getState().domains[HUB_ID]?.data.devices[MOCK_DEFAULTS.devicePhoneId];
    expect(phoneBefore?.clients.some((c) => c.id === MOCK_DEFAULTS.clientIosId)).toBe(true);

    await h.run(revokeClientOp(h.runtime, HUB_ID, MOCK_DEFAULTS.clientIosId));
    const phoneAfter = h.runtime.store.getState().domains[HUB_ID]?.data.devices[MOCK_DEFAULTS.devicePhoneId];
    expect(phoneAfter?.clients.some((c) => c.id === MOCK_DEFAULTS.clientIosId)).toBe(false);

    let selfErr: unknown;
    try {
      await h.run(revokeClientOp(h.runtime, HUB_ID, MOCK_DEFAULTS.clientDesktopId));
    } catch (error) {
      selfErr = error;
    }
    expect(selfErr).toBeInstanceOf(CoveError);
    expect((selfErr as CoveError).name).toBe("is_current_client");
  });

  test("settingsOf preserves uninstalled, signed-out, and ready node agents (an unknown sign-in as null) and client ids", async () => {
    const h = await setup();
    const entry = h.runtime.store.getState().domains[HUB_ID];
    const mbp = entry?.data.devices[MOCK_DEFAULTS.deviceMbpId];
    if (!entry || !mbp?.node) throw new Error("missing mbp node");
    const patchedNode = {
      ...mbp.node,
      agents: [
        { agent: "claude-code", name: "Claude Code", installed: true, installable: true, version: "2.4.1", login: { state: "ok" as const }, checked_at: "2026-12-07T02:00:00.000Z" },
        { agent: "codex", name: "Codex", installed: true, installable: true, version: "1.2.0", login: { state: "required" as const }, checked_at: "2026-12-07T02:00:00.000Z" },
        { agent: "agy", name: "Agy", installed: false, installable: true, login: { state: "unknown" as const }, checked_at: "2026-12-07T02:00:00.000Z" },
      ],
    };
    const hub = h.runtime.store.getState();
    const patchedHub = {
      ...hub,
      domains: {
        ...hub.domains,
        [HUB_ID]: {
          ...entry,
          data: { ...entry.data, devices: { ...entry.data.devices, [mbp.id]: { ...mbp, node: patchedNode } } },
        },
      },
    };
    const projected = settingsOf(patchedHub, structuredClone(settingsJson.empty), "0.1.0");
    const machine = projected.machines[scoped(HUB_ID, mbp.id)] as { agents: { id: string; installed: boolean; logged_in: boolean | null }[] };
    expect(machine.agents).toHaveLength(3);
    expect(machine.agents.map((a) => [a.id, a.installed, a.logged_in])).toEqual([
      ["claude-code", true, true],
      ["codex", true, false],
      ["agy", false, null],
    ]);
    const clients = projected.clients[HUB_ID] as { id?: string; current?: boolean }[];
    expect(clients.some((c) => c.id === MOCK_DEFAULTS.clientDesktopId && c.current === true)).toBe(true);
  });
});

describe("model services over the domain link", () => {
  const form = { name: "Remote", agent: "codex", config: PROVIDER_EXAMPLES.toml.split("\n").slice(0, -1).join("\n"), key: "test-only-4abc" };
  test("create, rename with an empty key, edit a model, clear native settings and remove both", async () => {
    const h = await setup();
    const link = h.runtime.link(HUB_ID);
    if (!link) throw new Error("no link");
    const write = (change: EditService) => h.run(editService(link, change, { ids: h.ids }));
    const rows = async () => {
      const providers = h.runtime.store.getState().domains[HUB_ID]?.data.providers ?? {};
      return providerRows(providers, await h.run(readModels(link, 1)));
    };
    expect(await write({ kind: "provider", form, editing: null })).toBeNull();
    const p = (await rows()).find((row) => row.name === form.name);
    if (!p) throw new Error("no registration");
    expect(p.key_last4).toBe("4abc");
    expect(JSON.stringify(p)).not.toContain(form.key);
    const edit = { ...providerForm(p), name: "Renamed" };
    expect(await write({ kind: "provider", form: edit, editing: p })).toBeNull();
    expect(await write({ kind: "provider", form: edit, editing: p })).toBe("conflict");
    const renamed = (await rows()).find((row) => row.id === p.id);
    expect(renamed).toMatchObject({ key_last4: "4abc", name: "Renamed" });
    const add = { name: "a/b", context: "8192", efforts: ["low"], effort: "low", image: false, other: PROVIDER_EXAMPLES.toml_other };
    expect(await write({ kind: "model", provider: p.id, form: add, editing: null })).toBeNull();
    const model = (await rows()).find((row) => row.id === p.id)?.models[0];
    if (!model) throw new Error("no model");
    expect(modelForm(model)).toEqual(add);
    const update = { ...add, name: "other", image: true, other: "", effort: null, efforts: [] };
    expect(await write({ kind: "model", provider: p.id, form: update, editing: model })).toBeNull();
    expect(await write({ kind: "model", provider: p.id, form: add, editing: model })).toBe("conflict");
    const edited = (await rows()).find((row) => row.id === p.id)?.models[0];
    if (!edited) throw new Error("no edited model");
    expect(modelForm(edited)).toEqual(update);
    expect(await write({ kind: "removeModel", provider: p.id, id: edited.id })).toBeNull();
    expect((await rows()).find((row) => row.id === p.id)?.models).toEqual([]);
    expect(await write({ kind: "removeProvider", id: p.id })).toBeNull();
    expect((await rows()).some((row) => row.id === p.id)).toBe(false);
  });

  test("only a field error name comes back, and a disconnected write never goes out", async () => {
    const h = await setup();
    const write = (config: string, key = "") => h.run(editService(h.runtime.link(HUB_ID), { kind: "provider", form: { ...form, config, key }, editing: null }, { ids: h.ids }));
    expect(await write(form.config)).toBe("invalid_secret");
    expect(await write("bad " + form.key, form.key)).toBe("invalid_params");
    expect(await write(form.config, form.key)).toBeNull();
    expect(await write(form.config, form.key)).toBe("name_taken");
    h.bridge.close();
    const count = h.wire.methods.length;
    expect(await write(form.config, form.key)).toBe("unavailable");
    expect(h.wire.methods).toHaveLength(count);
  });
});

test("ABP labels are display-only and apply only to matching subscription models", () => {
  const label = modelLabels([
    { id: "mode", category: "mode", label: "Mode", settable: true, choices: [{ value: "shared", label: "Wrong option" }] },
    { id: "model", category: "model", label: "Model", settable: true, choices: [{ value: "shared", label: "Friendly name" }, { value: "no-label" }] },
  ]);
  const choice = { service: null, model: "shared", effort: "high" };
  expect(label(choice.service, choice.model)).toBe("Friendly name");
  expect(modelConfig(choice)).toEqual({ model: "shared", effort: "high" });
  expect(label("provider", choice.model)).toBe("shared");
  expect(label(null, "no-label")).toBe("no-label");
  expect(label(null, "unlisted")).toBe("unlisted");
  expect(modelLabels([])(null, choice.model)).toBe("shared");
});

test("an unprobed subscription uses ABP choices without overriding a reported catalogue or third-party groups", () => {
  const abp = configPills([{ id: "model", category: "model", label: "Model", settable: true, choices: [{ value: "native", efforts: ["high"] }] }]).model;
  const provider = { provider: "provider", name: "Other", models: [{ name: "native", efforts: [], default_effort: null, image_input: false }] };
  const groups = withSubscription([{ provider: null, name: null, models: [] }, provider], abp);
  expect(groups[0]).toEqual({ provider: null, name: null, models: [{ name: "native", efforts: ["high"], default_effort: null, image_input: true }] });
  expect(groups[1]).toBe(provider);
  const reported = [{ provider: null, name: null, models: provider.models }, provider];
  expect(withSubscription(reported, abp)).toBe(reported);
});

test("menu pages, provider-scoped names, explicit launch options and switches on the next prompt", async () => {
  const h = await setup();
  const link = h.runtime.link(HUB_ID);
  if (!link) throw new Error("no domain");
  const data = () => h.runtime.store.getState().domains[HUB_ID]?.data;
  const device = MOCK_DEFAULTS.deviceMbpId;
  const agent = PROVIDER_EXAMPLES.agent;
  const main = Object.values(data()?.workspaces ?? {})
    .find((w) => w.device === device && w.kind === "git")
    ?.worktrees.find((w) => w.main);
  if (!main) throw new Error("no checkout");
  const menu = () => h.run(readMenu(link, device, agent, data()?.providers ?? {}, { limit: 1 }));
  const [own, group] = await menu();
  const same = own?.models[0];
  if (!own || !same || !group?.provider) throw new Error("no menu");
  expect(own?.provider).toBeNull();
  expect(launchSelection({ service: "removed", model: "deleted", effort: "low" }, {}, [own, group]).choice.model).toBe("opus");
  expect(own?.models.map((item) => item.name)).toEqual(["opus", "fable", "sonnet", "haiku"]);
  const service = group.provider;
  const form = { name: same.name, context: "8000", efforts: [], effort: null, image: false, other: "" };
  expect(await h.run(editService(link, { kind: "model", provider: service, form, editing: null }, { ids: h.ids }))).toBeNull();
  const groups = await menu();
  expect(groups[1]?.models).toHaveLength(2);
  const current = configPills([]).model;
  const launch = launchSelection({ service, model: same.name, effort: "" }, { mode: "edits" }, groups);
  expect(launch.values).toEqual({ mode: "edits", model: same.name });
  expect(launch.image).toBe(false);
  expect(menuItem(groups, { ...launch.choice, service: null })).toEqual(same);
  expect(launchSelection(undefined, {}, groups).values).toEqual({ model: same.name, ...(same.default_effort ? { effort: same.default_effort } : {}) });
  const files: { image: boolean; asFile?: boolean }[] = [{ image: true }];
  const [file] = forModel(files, launch.image);
  const part = classifyAttachmentPart({ ref: "r", kind: "image", mime: "image/png", name: "sample.png", size: 8 }, { asFile: file?.asFile === true });
  expect(part.type).toBe("attachment");
  const outcome = await h.run(createSessionOp(h.runtime, { hubId: HUB_ID, device, agent, place: { worktree: main.id }, service: launch.choice.service, config: launch.values, ids: h.ids }));
  if (!outcome.ok) throw new Error(outcome.kind);
  const read = () => data()?.sessions[outcome.result.session.id];
  expect(sessionSelection(read(), current)).toEqual(launch.choice);
  const next = { service, model: PROVIDER_EXAMPLES.model.name, effort: "max" };
  await h.run(applyModelPick(h.runtime, outcome.scopedId, current, next, true));
  expect(read()?.pending_switch).toEqual(next);
  expect(sessionSelection(read(), current)).toEqual(next);
  expect(h.wire.methods.filter((m) => m === "_cove/session/switch_service")).toHaveLength(1);
  await h.run(sendPrompt(h.runtime, outcome.scopedId, [{ type: "text", text: "test" }], { ids: h.ids }));
  expect(read()?.pending_switch).toBeUndefined();
  expect(sessionSelection(read(), current)).toEqual(next);
  const back = { service: null, model: same.name, effort: "" };
  await h.run(applyModelPick(h.runtime, outcome.scopedId, current, back, true));
  expect(sessionSelection(read(), current)).toEqual(back);
  expect(h.wire.methods).not.toContain("session/set_config");
});

describe("live device topology and update rounds", () => {
  test("a drawer refresh reads the selected device once, retaining a newer watch event and using cached data offline", async () => {
    const { runtime, wire, run, bridge } = await setup();
    const id = MOCK_DEFAULTS.deviceMbpId;
    const row = wire.hub.state.devices.get(id);
    if (!row) throw new Error("missing device");
    const read = () => runtime.store.getState().domains[HUB_ID]?.data.devices[id];
    wire.hub.state.devices.set(id, { ...row, name: "Drawer" });
    await run(runtime.refreshDevice(HUB_ID, id));
    expect(read()?.name).toBe("Drawer");
    expect(wire.requests.filter((x) => x.method === "_cove/device/get")).toEqual([{ method: "_cove/device/get", params: { device: id } }]);
    const pending = runtime.refreshDevice(HUB_ID, id);
    wire.hub.callOp("device/rename", { device: id, version: row.version, name: "New name" });
    await run(pending);
    expect(read()?.name).toBe("New name");
    bridge.close();
    const count = wire.requests.length;
    await runtime.refreshDevice(HUB_ID, id);
    expect(wire.requests).toHaveLength(count);
    expect(read()?.name).toBe("New name");
  });

  test("the confirmed release is sent once, status follows the watch and fades only after completion", async () => {
    const { runtime, wire, run } = await setup(["update-available"]);
    const clock = new StepClock();
    clock.t = MOCK_DEFAULTS.baseTimeMs;
    let rounds: Record<string, Round> = {};
    const off = watchRounds(runtime, clock, (r) => {
      rounds = r;
    });
    const data = settingsOf(runtime.store.getState(), structuredClone(settingsJson.empty), "1.0.0");
    expect(data.domains[HUB_ID]).toMatchObject({ available: "0.3.0" });
    expect(rounds).toEqual({});
    await expect(run(updateDevicesOp(runtime, HUB_ID, "0.2.0", "wrong-version"))).rejects.toMatchObject({ name: "version_changed" });
    const { round } = await run(updateDevicesOp(runtime, HUB_ID, "0.3.0", "update-1"));
    expect(wire.requests.filter((r) => r.method === "_cove/update/start").map((r) => r.params)).toEqual([
      { request_id: "wrong-version", version: "0.2.0" },
      { request_id: "update-1", version: "0.3.0" },
    ]);
    expect(rounds[HUB_ID]).toMatchObject({ state: "done", hub: "updated", done: round.done + 1, total: round.total + 1 });
    expect(rounds[HUB_ID]?.nodes[scoped(HUB_ID, MOCK_DEFAULTS.deviceMiniId)]).toBe("updated");
    clock.advance(UPDATED_MS);
    expect(rounds).toEqual({});
    off();
  });

  test("running, failed and rolled-back rounds count hub and node roles independently", async () => {
    for (const scenario of ["update-running", "update-failed", "update-hub-failed"] as const) {
      const { runtime, wire, run } = await setup([scenario]);
      const clock = new StepClock();
      clock.t = MOCK_DEFAULTS.baseTimeMs;
      let rounds: Record<string, Round> = {};
      const off = watchRounds(runtime, clock, (r) => {
        rounds = r;
      });
      const round = rounds[HUB_ID];
      if (scenario === "update-running") {
        expect(round).toMatchObject({ state: "running", hub: "updated", done: 3, total: 4 });
        expect(Object.values(round?.nodes ?? {})).toContain("updating");
      } else {
        if (scenario === "update-hub-failed") expect(round).toMatchObject({ hub: "failed", failed: 1, nodes: {} });
        else expect(round).toMatchObject({ state: "failed", failed: 1, hub: "updated", errors: { [scoped(HUB_ID, MOCK_DEFAULTS.deviceBuildId)]: "download_failed" } });
        const result = await run(updateDevicesOp(runtime, HUB_ID, null, "retry-1"));
        expect(wire.requests.filter((r) => r.method === "_cove/update/retry")).toEqual([{ method: "_cove/update/retry", params: { request_id: "retry-1" } }]);
        expect(rounds[HUB_ID]?.failed).toBe(0);
        expect(rounds[HUB_ID]?.total).toBe(result.round.total + Number(result.round.hub !== undefined));
      }
      off();
    }
  });

  test("removing the node preserves the physical device's client role", async () => {
    const { runtime, run } = await setup();
    const id = MOCK_DEFAULTS.deviceMbpId;
    const device = () => runtime.store.getState().domains[HUB_ID]?.data.devices[id];
    const clients = device()?.clients;
    expect(clients?.length).toBeGreaterThan(0);
    expect(device()?.node).toBeDefined();
    await run(removeNodeOp(runtime, HUB_ID, id, "remove-1"));
    expect(device()?.node).toBeUndefined();
    expect(device()?.clients).toEqual(clients);
  });
});

describe("model menu on the launch device", () => {
  const abp = configPills([{ id: "model", category: "model", label: "Model", settable: true, choices: [{ value: "native" }] }]).model;
  const first = { name: "first", efforts: ["low", "high"], default_effort: "high", image_input: true };
  const second = { name: "second", efforts: ["low", "medium"], default_effort: "medium", image_input: false };
  const subscription = { provider: null, name: null, models: [first] };
  const provider = { provider: "p", name: "Gateway", models: [second] };
  const groups = [subscription, provider];

  test("signed out hides both reported and fallback subscription without losing the first provider", () => {
    expect(withSubscription(groups, abp, true)).toEqual([provider]);
    expect(withSubscription([], abp, true)).toEqual([]);
  });

  test("a hidden subscription still determines how its running session sends photos", () => {
    const cached = [second];
    const visible = withSubscription(groups, abp, true, cached);
    const current = { service: null, model: second.name, effort: "low" };
    expect(menuItem(visible, current)).toBeUndefined();
    expect(sessionSupportsImages(visible, current, cached)).toBe(false);
    expect(sessionSupportsImages(visible, { ...current, service: "removed" }, cached)).toBe(true);
  });

  for (const [model, effort, service, expected] of [
    ["second", "low", "p", { model: "second", effort: "low" }],
    ["second", "high", "p", { model: "second", effort: "medium" }],
    ["second", "low", "deleted", { model: "first", effort: "high" }],
    ["other", "low", "p", { model: "first", effort: "high" }],
  ] as const) {
    test([service, model, effort].join("/"), () => {
      const launch = launchSelection({ service, model, effort }, { mode: "safe" }, groups);
      expect(launch.values).toEqual({ mode: "safe", ...expected });
      expect(launch.choice.service).toBe(expected.model === "first" ? null : "p");
      expect(launch.image).toBe(expected.model === "first");
    });
  }

  test("a failed menu read hides the cached choice and creates once without a service, model or effort", async () => {
    const h = await setup();
    const device = MOCK_DEFAULTS.deviceMbpId;
    const workspaces = h.runtime.store.getState().domains[HUB_ID]?.data.workspaces;
    const main = Object.values(workspaces ?? {})
      .find((w) => w.device === device && w.kind === "git")
      ?.worktrees.find((w) => w.main);
    if (!main) throw new Error("no checkout");
    const cached = { service: provider.provider, model: second.name, effort: "low" };
    const launch = launchSelection(cached, { mode: "edits", ...modelConfig(cached) }, groups, true);
    expect(launch.choice.model).toBe("");
    const result = await h.run(
      createSessionOp(h.runtime, {
        hubId: HUB_ID,
        device,
        agent: PROVIDER_EXAMPLES.agent,
        place: { worktree: main.id },
        service: launch.choice.service,
        config: launch.values,
        ids: h.ids,
      }),
    );
    expect(result.ok).toBe(true);
    const creates = h.wire.requests.filter((r) => r.method === "_cove/session/create");
    expect(creates).toHaveLength(1);
    expect(creates[0]?.params).not.toHaveProperty("service");
    expect(creates[0]?.params).toHaveProperty("config", { mode: "edits" });
  });

  test("a provider can be first, and an empty menu strips unavailable launch settings", () => {
    const stale = { service: null, model: "first", effort: "high" };
    expect(launchSelection(stale, {}, [provider])).toMatchObject({ choice: { service: "p", model: "second", effort: "medium" }, values: { model: "second", effort: "medium" } });
    expect(launchSelection(stale, { mode: "safe", ...modelConfig(stale) }, []).values).toEqual({ mode: "safe" });
  });
});
