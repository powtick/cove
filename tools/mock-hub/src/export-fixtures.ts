// Builds and writes schema-validated ABP + `_cove` fixture snapshots (`tools/mock-hub/fixtures/default.json`)
// for offline Desktop (TS) and iOS (Swift) unit tests.
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type HostInfo, METHODS, type SessionSnapshot } from "@agent-bridge/protocol";
import {
  CONNECTION_METHODS,
  COVE_API_VERSION,
  type CoveSession,
  CoveSessionSchema,
  type CoveTask,
  CoveTaskSchema,
  type CoveWorkspace,
  CoveWorkspaceSchema,
  type Device,
  DeviceSchema,
  type Domain,
  DomainSchema,
  OPS,
  type OpResult,
  type Plugin,
  type PluginLibrary,
  PluginLibrarySchema,
  PluginSchema,
  type Posted,
  PostedSchema,
  type Provider,
  type ProviderModel,
  ProviderModelSchema,
  ProviderSchema,
  SHARED_CONSTANTS,
  type TaskRun,
  TaskRunSchema,
} from "@cove/backend/ops";
import { pluginView } from "./plugins.js";
import { assertValid, assertValidJson } from "./protocol.js";
import { mockModelMenu } from "./providers.js";
import { createSeedState, MOCK_DEFAULTS, MOCK_MODULES } from "./seed.js";
import { coveSessionView, deviceView, hostInfoOf, nowIso, type ScenarioName } from "./state.js";

export interface MockFixtureBundle {
  readonly meta: {
    readonly scenario: ScenarioName;
    readonly hub_version: string;
    readonly now: string;
    readonly client_id: string;
    readonly device_id: string;
  };
  readonly hello: Record<string, unknown>;
  readonly domain: Domain;
  readonly devices: Device[];
  readonly hosts: HostInfo[];
  readonly workspaces: CoveWorkspace[];
  readonly sessions: CoveSession[];
  readonly abp_snapshots: Record<string, SessionSnapshot>;
  readonly providers: Provider[];
  readonly models: ProviderModel[];
  /** First menu page per group for each agent on the fixture's client device. */
  readonly model_menus: Record<string, OpResult<"model/menu">[]>;
  readonly tasks: CoveTask[];
  readonly task_runs: Record<string, TaskRun[]>;
  readonly plugins: Plugin[];
  readonly plugin_libraries: PluginLibrary[];
  readonly notifications: Posted[];
}

/** Builds a deterministic, schema-validated snapshot of the mock hub's seed state for a given scenario. */
export function buildFixtureBundle(scenario: ScenarioName = "default"): MockFixtureBundle {
  const state = createSeedState({ scenarios: [scenario] });
  const clientId = MOCK_DEFAULTS.clientDesktopId;
  const deviceId = MOCK_DEFAULTS.deviceMbpId;

  const hello = assertValid("fixture.hello", CONNECTION_METHODS.hello.result, {
    api: COVE_API_VERSION,
    hub: { id: state.domain.hub_id, name: state.domain.name, version: state.domain.hub_version },
    client: { id: clientId, device: deviceId },
    modules: [...MOCK_MODULES],
    server_time: nowIso(state),
    constants: SHARED_CONSTANTS,
  }) as unknown as Record<string, unknown>;

  const domain = assertValid("fixture.domain", DomainSchema, state.domain);
  const devices = [...state.devices.values()].map((d) => assertValid("fixture.device", DeviceSchema, deviceView(d, clientId, deviceId)));

  const hosts = [...state.devices.values()].map((d) => hostInfoOf(d)).filter((h): h is HostInfo => h !== undefined);
  assertValidJson("fixture.hosts", METHODS["hosts/list"].result, { hosts });

  const workspaces = [...state.workspaces.values()].map((w) => assertValid("fixture.workspace", CoveWorkspaceSchema, w));
  const sessions = [...state.sessions.values()].map((rec) => assertValid("fixture.session", CoveSessionSchema, coveSessionView(rec)));

  const abpSnapshots: Record<string, SessionSnapshot> = {};
  for (const rec of state.sessions.values()) {
    const snap: SessionSnapshot = {
      session: rec.session,
      cursor: { epoch: rec.epoch, seq: rec.seq },
      turns: rec.turns,
      items: rec.items,
      interactions: rec.interactions,
      inputs: rec.inputs,
      has_more_before: false,
      ...(rec.status ? { status: rec.status } : {}),
    };
    assertValidJson(`fixture.snapshot(${rec.id})`, METHODS["session/subscribe"].result, { mode: "snapshot", snapshot: snap });
    abpSnapshots[rec.id] = snap;
  }

  const providers = [...state.providers.values()].map((p) => assertValid("fixture.provider", ProviderSchema, p));
  const models = [...state.models.values()].map((m) => assertValid("fixture.model", ProviderModelSchema, m));
  const modelMenus: MockFixtureBundle["model_menus"] = {};
  for (const { agent } of state.devices.get(deviceId)?.node?.agents ?? []) {
    const groups = [undefined, ...providers.filter((p) => p.agent === agent).map((p) => p.id)];
    modelMenus[agent] = groups.map((provider) => assertValid("fixture.model_menu", OPS["model/menu"].result, mockModelMenu(state, { device: deviceId, agent, provider })));
  }
  const tasks = [...state.tasks.values()].map((t) => assertValid("fixture.task", CoveTaskSchema, t));

  const taskRuns: Record<string, TaskRun[]> = {};
  for (const [taskId, runs] of state.taskRuns) {
    taskRuns[taskId] = runs.map((r) => assertValid(`fixture.task_run(${taskId})`, TaskRunSchema, r));
  }

  const notifications = state.notifications.map((p) => assertValid("fixture.notification", PostedSchema, p));

  return {
    meta: {
      scenario,
      hub_version: state.hubVersion,
      now: nowIso(state),
      client_id: clientId,
      device_id: deviceId,
    },
    hello,
    domain,
    devices,
    hosts,
    workspaces,
    sessions,
    abp_snapshots: abpSnapshots,
    providers,
    models,
    model_menus: modelMenus,
    tasks,
    task_runs: taskRuns,
    plugins: [...state.plugins.installed.values()].map((plugin) => assertValid("fixture.plugin", PluginSchema, pluginView(state, plugin))),
    plugin_libraries: [...state.plugins.libraries.values()].map((library) => assertValid("fixture.plugin_library", PluginLibrarySchema, library)),
    notifications,
  };
}

if (import.meta.main) {
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, "../fixtures/default.json");
  const bundle = buildFixtureBundle("default");
  writeFileSync(outPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  process.stdout.write(`Wrote ${outPath}\n`);
}
