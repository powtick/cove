// Renderer wiring for confirmed local send-failure system notifications (design/components.md §13, states.md §1).

import { makeT } from "@design/strings/format.js";
import strings from "../../../shared/strings.json";
import { bridge } from "../platform/electron";
import { useStore } from "../store";
import { live } from "./live";
import { LocalSendNoticeTracker, localSendNoticeId } from "./local-send-notice";
import { sendFailure } from "./messages";
import { type OutboxNoticeSink, type Outgoing, setOutboxNoticeSink } from "./outbox";
import { lookingAt, usePresence } from "./presence";
import { useNotifyPrefsState } from "./settings-web";
import { unscoped } from "./view";

const DEFAULT_ERROR_PREFS = { error: true, sound: true };

const tracker = (() => {
  const hubBridge = bridge()?.hub;
  if (!hubBridge || typeof hubBridge.showLocalNotice !== "function" || typeof hubBridge.withdrawLocalNotices !== "function") return null;
  return new LocalSendNoticeTracker({
    show: (notice) => hubBridge.showLocalNotice(notice),
    withdraw: (ids) => hubBridge.withdrawLocalNotices(ids),
  });
})();

function sessionMeta(key: string): { title: string; device: string; agent: string } | null {
  const { snap } = useStore.getState();
  const session = snap.sessions.find((s) => s.id === key) ?? snap.archived.find((s) => s.id === key);
  if (!session) return null;
  const device = snap.machines.find((m) => m.id === session.machine)?.name ?? "";
  return { title: session.title, device, agent: session.agent };
}

function buildSink(): OutboxNoticeSink | null {
  if (!tracker || !live) return null;
  const runtime = live;
  return {
    failed: (key: string, outgoing: Outgoing) => {
      if (!outgoing.unsent) return;
      const target = unscoped(key);
      if (!target) return;
      // Viewing this session in the foreground: show inline under the bubble only, never a system alert.
      const store = useStore.getState();
      if (lookingAt(store, usePresence.getState(), runtime.store.getState()) === key) return;
      const prefs = useNotifyPrefsState.getState().byHub[target.hub] ?? DEFAULT_ERROR_PREFS;
      if (!prefs.error) return;
      const meta = sessionMeta(key);
      if (!meta) return;
      const t = makeT(strings[store.lang]);
      const body = sendFailure(t, outgoing.unsent, { machine: meta.device, agent: t(`agent.${meta.agent}`) });
      tracker.post(key, outgoing.id, {
        id: localSendNoticeId(target.hub, outgoing.id),
        hub_id: target.hub,
        session: target.id,
        title: meta.title,
        device: meta.device,
        agent: meta.agent,
        body,
        sound: prefs.sound,
      });
    },
    cleared: (key: string, inputId: string) => {
      tracker.withdrawInput(key, inputId);
    },
    clearDomain: (hubId: string) => {
      tracker.withdrawDomain(hubId);
    },
  };
}

let wired = false;

/** Installs the local send-failure sink once for the desktop app's live outbox. */
export function initLocalSendNotices(): void {
  if (wired) return;
  wired = true;
  const sink = buildSink();
  if (sink) setOutboxNoticeSink(sink);
}

/** Withdraws any local send-failure notifications for `key` once the user is looking at it. */
export function withdrawLocalSendNoticesForSession(key: string): void {
  tracker?.withdrawSession(key);
}
