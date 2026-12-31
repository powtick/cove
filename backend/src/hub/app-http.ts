// Bind HTTP routes to the same authentication, transfer and publication state as the gateway.
import type { HubApp, HubAppOptions } from "./app.js";
import { HubHttp } from "./http/router.js";

export function wireHttp(app: HubApp, options: HubAppOptions): HubHttp {
  const { db, clock } = options;
  return new HubHttp({
    db,
    clock,
    newId: options.newId,
    randomBytes: options.randomBytes,
    push: app.push,
    pairLimiter: app.limiters.pairing,
    joinLimiter: app.limiters.join,
    minClient: options.minClient,
    hub: options.hub,
    releaseKey: options.releaseKey,
    releases: options.update?.releases,
    fsDownloads: app.fsDownloads,
    attachments: {
      db,
      uploads: app.uploads,
      inputs: app.plugins?.inputs,
      store: options.attachmentStore,
      launching: (device, ref) => app.launches.carries(device, ref),
    },
    effects: (effects) => app.gateway.applyEffects(effects),
    closeClients: (clients, reason) => app.gateway.closeClients(clients, reason),
  });
}
