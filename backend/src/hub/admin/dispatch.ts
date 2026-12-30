// The running hub's private administration entry point. All requests have already crossed the same-user socket.
import { connectLink, OPS } from "../../ops/index.js";
import type { Logger } from "../../shared/log.js";
import type { HubApp } from "../app.js";
import { createPairingCode, type PairingDeps } from "../auth/pairing.js";
import { hubDevice } from "../db/repos/devices.js";
import { readSettings } from "../db/repos/settings.js";
import type { HubIdentity } from "../handlers/context.js";
import { ensureDailyBackup, type RecurringDeps } from "../jobs/handlers.js";
import { ok, refuse } from "../outcome.js";
import type { ReleaseCatalog } from "../updates/catalog.js";
import type { ReleasePull } from "../updates/pull.js";
import { type AdminRequest, AdminRequestSchema, type PairingDone, waitingForHostAddresses } from "./protocol.js";
import { type SetupDeps, setupDomain } from "./setup.js";

interface AdminDeps extends SetupDeps, RecurringDeps, PairingDeps {
  readonly hub: HubIdentity;
  readonly catalog?: ReleaseCatalog;
  readonly pull?: ReleasePull | undefined;
  readonly app: HubApp;
  readonly localAddr: string;
  readonly wakeJobs: () => void;
  readonly log: Logger;
}

export function adminDispatch(deps: AdminDeps): (text: string) => Promise<unknown> {
  // In particular, only one setup may choose and write the recovery key.
  let tail = Promise.resolve();
  return async (text) => {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return refuse("invalid_params");
    }
    const request = AdminRequestSchema.safeParse(raw);
    if (!request.success) return refuse("invalid_params");
    const reply = tail
      .then(() => dispatch(deps, request.data))
      .catch(() => {
        // Neither an error's message nor a Zod diagnostic belongs in logs for these secret-bearing requests.
        deps.log.error("admin_request_failed", { op: request.data.op });
        return refuse("internal");
      });
    tail = reply.then(() => undefined);
    return reply;
  };
}

async function dispatch(deps: AdminDeps, request: AdminRequest) {
  const { db, app, hub } = deps;
  const target = { hub_id: hub.id, addrs: [...hub.addrs], ...(hub.lan_first && { lan_first: true }), fingerprint: hub.fingerprint };
  switch (request.op) {
    case "release_token":
      if (!deps.pull) return refuse("internal");
      await deps.pull.replaceToken(request.params.token);
      return ok({ saved: true });
    case "upgrade":
      return upgrade(deps, request.params);
    case "status": {
      const setupDone = (await readSettings(db)) !== undefined;
      return ok({
        ...target,
        version: hub.version,
        local_addr: deps.localAddr,
        install: hub.install,
        online_nodes: app.registry.all().length,
        setup_done: setupDone,
        ...(deps.pull && { release: deps.pull.status }),
        ...(setupDone ? { link: connectLink(target) } : {}),
      });
    }
    case "setup": {
      const dockerHostOnline = hub.install === "docker" && app.registry.all().some((node) => node.dockerHost);
      const result = await setupDomain({ ...deps, dockerHostOnline }, request.params.initial);
      if (result.ok) {
        if (deps.backupEnabled !== false) await ensureDailyBackup(deps);
        deps.wakeJobs();
      }
      return result;
    }
    case "create_pairing": {
      // A pairing code belongs to a domain; there is none before `cove hub setup`.
      if ((await readSettings(db)) === undefined) return refuse("setup_not_done");
      if (waitingForHostAddresses(hub.install, target.addrs)) return refuse("host_unreachable", { waiting_for_host_addresses: true });
      const { code, expires_at } = await createPairingCode(deps);
      const done: PairingDone = { link: connectLink({ ...target, code }), expires_at: expires_at.toISOString() };
      return ok(done);
    }
  }
}

async function upgrade(deps: AdminDeps, params: Extract<AdminRequest, { op: "upgrade" }>["params"]) {
  const { db, app, hub } = deps;
  const device = await hubDevice(db);
  if (!device) return refuse("setup_not_done");
  const { bundle, stage_only } = params;
  let version = deps.catalog?.available(hub.version)?.version;
  if (bundle) {
    version = await deps.catalog?.importBundle(bundle);
    if (!version) return refuse("invalid_params", { field: "bundle" });
    await app.gateway.publisher.domain();
  }
  if (!version) return refuse("no_update_available");
  if (stage_only || version === hub.version) return ok({ version });
  const { outcome, effects } = await app.gateway.calls.call({ kind: "person", device: device.id }, "update/start", { request_id: deps.newId(), version });
  if (!outcome.ok) return outcome;
  await app.gateway.applyEffects(effects);
  return ok({ version, round: OPS["update/start"].result.parse(outcome.value).round });
}
