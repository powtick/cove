// The session page in the App: the feed of the session on screen (feed.ts) follows the detail, and the
// page reads its conversation from it (timeline.ts). A browser tab (the dev preview) has no feed and keeps
// the samples. A session finishing while the person is looking at it is seen (opening one says so in store.ts);
// one finishing behind another program, or while they are away, is seen once they look (presence.ts).

import { useLayoutEffect, useMemo } from "react";
import { useStore as useZustand } from "zustand";
import { createStore } from "zustand/vanilla";
import { runDetached } from "../../../shared/detached";
import type { SessionError } from "../conversation";
import type { Session } from "../shared";
import { attentionOf, hasChat } from "../shared";
import { useStore } from "../store";
import { markSeenOnHub } from "./actions";
import { reconcileAsyncSnapshot } from "./async-replies";
import { attachPending } from "./background-actions";
import { EMPTY_FEED, type FeedState } from "./feed";
import { type HubDataRuntime, NO_HUB } from "./hub";
import { observeInteraction } from "./interaction-send";
import { interrupting } from "./interrupts";
import { NO_LAUNCH } from "./launch";
import { background, feed, live } from "./live";
import { initLocalSendNotices, withdrawLocalSendNoticesForSession } from "./local-send-web";
import { useInputActions, useInputSwitches, useOutgoing } from "./outbox";
import { type Creation, creationsOf, loadCreated, madeBy, usePeers } from "./peers";
import { lookingAt, usePresence } from "./presence";
import { type Timeline, timelineOf } from "./timeline";
import { summaryTailError } from "./timeline-error";
import { scoped, unscoped } from "./view";

const NO_PENDING = createStore<ReadonlyMap<string, never>>()(() => new Map<string, never>());
const NO_FEED = createStore<FeedState>()(() => EMPTY_FEED);

/** A device's name on a hub, for who sent a message. */
function deviceName(hubId: string, id: string): string {
  return live?.store.getState().domains[hubId]?.data.devices[id]?.name ?? "";
}

/** The originating launch, scoped to its domain and the session it returned. */
export function useSessionLaunch(id: string) {
  const key = unscoped(id);
  return useZustand((key && live?.link(key.hub)?.launches.store) || NO_LAUNCH, (s) => (key ? s.sessions.get(key.id) : undefined));
}

/** Fallback tail error from the hub session list before a subscribed snapshot arrives. */
export function useSummaryError(id: string): SessionError | undefined {
  const key = unscoped(id);
  const session = useZustand(live?.store ?? NO_HUB, (hub) => (key ? hub.domains[key.hub]?.data.sessions[key.id] : undefined));
  return useMemo(() => summaryTailError(session), [session]);
}

/** The conversation of `session` from the hub, while it is the one on screen; undefined otherwise (and in a browser tab). */
export function useTimeline(session: Session, writable: boolean): Timeline | undefined {
  const state = useSessionFeed(session);
  const hubId = state.open?.hubId;
  const { snapshot, status, streams, switches, phase } = state;
  const inputSwitches = useInputSwitches(session.id);
  const launch = useSessionLaunch(session.id);
  const outgoing = useOutgoing(session.id);
  const inputActions = useInputActions(session.id);
  const created = useCreations(session);
  const pending = useZustand(background?.store ?? NO_PENDING, (s) => s.get(session.id));
  const timeline = useMemo(() => {
    if (!hubId || !snapshot) return undefined;
    const cwd = live?.store.getState().domains[hubId]?.data.sessions[snapshot.session.id]?.worktree?.path ?? "";
    const interruptedHere = (turn: string) => interrupting(session.id, turn);
    const view = timelineOf(
      snapshot,
      { hubId, writable: writable && phase === "live", deviceName: (id) => deviceName(hubId, id), cwd, streams, switches, inputSwitches, interruptedHere, outgoing, inputActions, created, launch },
      status,
    );
    attachPending(view.work, pending);
    return view;
  }, [hubId, snapshot, status, streams, switches, inputSwitches, session.id, outgoing, inputActions, created, launch, pending, writable, phase]);
  useLayoutEffect(() => {
    if (!snapshot || phase !== "live") return;
    background?.observe(session.id, snapshot.cursor.epoch, timeline?.work);
    observeInteraction(session.id, timeline?.card);
    reconcileAsyncSnapshot(session.id, snapshot);
  }, [session.id, snapshot, timeline, phase]);
  return timeline;
}

/** The sessions `session`'s agent created (data/peers.ts): listed when it opened, and pushed by the session list since. */
function useCreations(session: Session): readonly Creation[] {
  const key = unscoped(session.id);
  const listed = usePeers((s) => s.created[session.id]);
  // Which sessions the session list says it made: a string, so the list's other changes do not draw again.
  const pushed = useZustand(live?.store ?? NO_HUB, (hub) =>
    key
      ? Object.values(hub.domains[key.hub]?.data.sessions ?? {})
          .filter((s) => madeBy(s, key.id))
          .map((s) => s.summary.id)
          .join()
      : "",
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pushed` says when the hub's list has another one.
  return useMemo(() => (key && live ? creationsOf(live.store.getState(), key.hub, key.id, listed) : []), [key?.hub, key?.id, listed, pushed]);
}

/** A feed is only usable by the page it belongs to, even during a switch between sessions. */
export function useSessionFeed(session: Session): FeedState {
  const key = unscoped(session.id);
  return useZustand(feed?.store ?? NO_FEED, (s) => (key && s.open?.hubId === key.hub && s.open.id === key.id ? s : NO_FEED.getState()));
}

export function retrySessionFeed(): void {
  feed?.resubscribe();
}

/** Keeps the feed on the session the detail shows, with its terminal when that face is up. */
export function followDetail(): () => void {
  const f = feed;
  if (!f) return () => undefined;
  initLocalSendNotices();
  let seen = "";
  const follow = () => {
    const s = useStore.getState();
    const key = s.detail.kind === "session" ? unscoped(s.detail.id) : null;
    if (!key || s.detail.kind !== "session") return f.close();
    const id = s.detail.id;
    const session = s.snap.sessions.find((x) => x.id === id) ?? s.snap.archived.find((x) => x.id === id);
    // A terminal-only agent shows its terminal whatever the face (Detail.tsx).
    f.open(key.hub, key.id, s.detail.face === "terminal" || (session !== undefined && !hasChat(session.agent)));
    // Finished while the person looks at it: seen (the list's dot goes out with the hub's next push).
    const looking = lookingAt(s, usePresence.getState(), live?.store.getState()) === id;
    if (looking) withdrawLocalSendNoticesForSession(id);
    if (session && looking && s.snap.sessions.includes(session) && attentionOf(session) === "done" && seen !== `${session.id}@${session.since}`) {
      seen = `${session.id}@${session.since}`;
      markSeenOnHub(session.id, s.snap.now > session.since ? s.snap.now : session.since);
    }
  };
  follow();
  const offStore = useStore.subscribe(follow);
  const offPresence = usePresence.subscribe(follow);
  const offCreated = live ? followCreations(live) : () => undefined;
  return () => {
    offStore();
    offPresence();
    offCreated();
  };
}

/** Reads what the session on screen created (components §6 Create): when it opens, and again each time its domain's link is back. */
function followCreations(runtime: HubDataRuntime): () => void {
  let read = "";
  const follow = () => {
    const d = useStore.getState().detail;
    const key = d.kind === "session" ? unscoped(d.id) : null;
    const want = key && runtime.store.getState().domains[key.hub]?.ready ? scoped(key.hub, key.id) : "";
    if (want === read) return;
    read = want;
    if (want) runDetached("peers.created", loadCreated(runtime, want));
  };
  follow();
  const offStore = useStore.subscribe(follow);
  const offHub = runtime.store.subscribe(follow);
  return () => {
    offStore();
    offHub();
  };
}

/** Whether the hub has turns of `session` older than the ones shown. */
export function useHasOlder(session: Session): boolean {
  const key = unscoped(session.id);
  return useZustand(feed?.store ?? NO_FEED, (s) => key !== null && s.open?.hubId === key.hub && s.open.id === key.id && s.snapshot?.has_more_before === true);
}

/** Reads the page of turns before the ones shown. */
export function readOlder(): void {
  if (feed) runDetached("feed.older", feed.older());
}
