// The real domains, in the App only (a browser tab keeps showing the samples): the data of every joined
// domain over the main process's connections, cached in IndexedDB. The window's stores start from it
// (store.ts, settings/store.ts, tasks/store.ts) and screens.ts keeps them in step with it.

import { APP_VERSION } from "../../../shared/version";
import { bridge } from "../platform/electron";
import { uploadAttachmentsOnHub } from "./attachments-web";
import { BackgroundActions } from "./background-actions";
import { cacheName, idbBackend } from "./cache-idb";
import { SessionFeeds } from "./feeds";
import { type HubDataRuntime, startHubData } from "./hub";
import { clearAnswers } from "./interaction-send";
import { type OutboxDeps, watchOutgoing } from "./outbox";
import { PresenceReporter, usePresence } from "./presence";

export const clock = {
  now: () => Date.now(),
  every: (ms: number, fn: () => void) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** The hub data of the App; null in a plain browser tab (the dev preview), which shows the samples. */
export const live: HubDataRuntime | null = (() => {
  const hub = bridge()?.hub;
  return hub ? startHubData({ bridge: hub, clock, version: APP_VERSION, cache: (hubId) => idbBackend(cacheName(hubId), indexedDB) }) : null;
})();

export const background = live ? new BackgroundActions(live) : null;

/** The sessions on screen, over their domains' links (the session pages); null in a browser tab. */
export const feeds: SessionFeeds | null = (() => {
  if (!live) return null;
  live.onDropped(clearAnswers);
  const f = new SessionFeeds(live);
  live.onEngine((hubId, output) => f.onEngine(hubId, output));
  return f;
})();

/** What sends the messages held here (data/outbox.ts): once each link is back, what waits for it goes. */
export const outbox: OutboxDeps | null = (() => {
  if (!live) return null;
  const deps: OutboxDeps = { runtime: live, now: clock.now, upload: (hubId, files, caps) => uploadAttachmentsOnHub(hubId, files, caps ? { caps } : {}) };
  watchOutgoing(deps);
  return deps;
})();

/** Where the person is, told to every domain whose hub has push on (data/presence.ts); null in a browser tab. */
export const presence: PresenceReporter | null = (() => {
  const host = bridge();
  if (!live || !host) return null;
  const reporter = new PresenceReporter({ runtime: live, clock });
  host.onIdle((sample) => {
    usePresence.setState({ idle_ms: sample.idle_ms });
    reporter.idle(sample);
  });
  return reporter;
})();
