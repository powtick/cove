// The session pages in the App: a feed for each session on screen (feed.ts) follows the panes, and each
// page reads its conversation from its own (timeline.ts). A browser tab (the dev preview) has no feed and keeps
// the samples. A session finishing while the person is looking at it is seen (opening one says so in store.ts);
// one finishing behind another program, or while they are away, is seen once they look (presence.ts).

import { useLayoutEffect, useMemo } from "react";
import { useStore as useZustand } from "zustand";
import { createStore } from "zustand/vanilla";
import { runDetached } from "../../../shared/detached";
import type { SessionError } from "../conversation";
import { heldPanes, type Pane } from "../panes";
import type { Session, Snapshot } from "../shared";
import { attentionOf, hasChat } from "../shared";
import { useStore } from "../store";
import { markSeenOnHub } from "./actions";
import { reconcileAsyncSnapshot } from "./async-replies";
import { attachPending } from "./background-actions";
import { EMPTY_FEED, type FeedState, type SessionFeed } from "./feed";
import type { Shown } from "./feeds";
import { type HubDataRuntime, NO_HUB } from "./hub";
import { observeInteraction } from "./interaction-send";
import { interrupting } from "./interrupts";
import { NO_LAUNCH } from "./launch";
import { background, feeds, live } from "./live";
import { initLocalSendNotices, withdrawLocalSendNoticesForSession } from "./local-send-web";
import { useInputActions, useInputSwitches, useOutgoing } from "./outbox";
import { type Creation, creationsOf, loadCreated, madeBy, usePeers } from "./peers";
import { lookingAt, usePresence } from "./presence";
import { type Timeline, timelineOf } from "./timeline";
import { summaryTailError } from "./timeline-error";
import { unscoped } from "./view";

const NO_PENDING = createStore<ReadonlyMap<string, never>>()(() => new Map<string, never>());
const NO_FEEDS = createStore<ReadonlyMap<string, SessionFeed>>()(() => new Map());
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

/** The conversation of `session` from the hub, while it is on screen; undefined otherwise (and in a browser tab). */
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

/** The feed of a session on screen, by its scoped id; undefined for any other. */
export function useFeed(id: string): SessionFeed | undefined {
  return useZustand(feeds?.store ?? NO_FEEDS, (all) => all.get(id));
}

/** What the feed of the session `id` says that `pick` asks for; of an empty one while it is not on screen. */
export function useFeedOf<T>(id: string, pick: (state: FeedState) => T): T {
  return useZustand(useFeed(id)?.store ?? NO_FEED, pick);
}

const whole = (state: FeedState) => state;

export function useSessionFeed(session: Session): FeedState {
  return useFeedOf(session.id, whole);
}

export function retrySessionFeed(session: Session): void {
  feeds?.of(session.id)?.resubscribe();
}

/** The session of a pane and whether its terminal is wanted. A terminal-only agent shows its terminal whatever the face (Detail.tsx). */
function shownIn({ id, face }: Pane, { sessions, archived }: Snapshot): Shown[] {
  const key = unscoped(id);
  const session = sessions.find((x) => x.id === id) ?? archived.find((x) => x.id === id);
  return key ? [{ hubId: key.hub, id: key.id, terminal: face === "terminal" || (session !== undefined && !hasChat(session.agent)) }] : [];
}

/** Keeps a feed on each session the pages hold, with its terminal when that face is up, and tells the hubs what was seen. */
export function followPanes(): () => void {
  const f = feeds;
  if (!f) return () => undefined;
  initLocalSendNotices();
  // The end of a turn each session was last said to be seen at.
  const seen = new Map<string, string>();
  const follow = () => {
    const s = useStore.getState();
    const held = heldPanes(s);
    f.show(held.flatMap((pane) => shownIn(pane, s.snap)));
    for (const { id } of held) {
      // Finished while the person looks at it: seen (the list's dot goes out with the hub's next push).
      if (!lookingAt(s, usePresence.getState(), id, live?.store.getState())) continue;
      withdrawLocalSendNoticesForSession(id);
      const session = s.snap.sessions.find((x) => x.id === id);
      if (!session || attentionOf(session) !== "done" || seen.get(id) === session.since) continue;
      seen.set(id, session.since);
      markSeenOnHub(id, s.snap.now > session.since ? s.snap.now : session.since);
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

/** Reads what the sessions the pages hold created (components §6 Create): when one opens, and again each time its domain's link is back. */
function followCreations(runtime: HubDataRuntime): () => void {
  let read: ReadonlySet<string> = new Set();
  const follow = () => {
    const { domains } = runtime.store.getState();
    const want = new Set(
      heldPanes(useStore.getState())
        .map((pane) => pane.id)
        .filter((id) => domains[unscoped(id)?.hub ?? ""]?.ready),
    );
    for (const id of want) if (!read.has(id)) runDetached("peers.created", loadCreated(runtime, id));
    read = want;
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
  return useFeedOf(session.id, (s) => s.snapshot?.has_more_before === true);
}

/** Reads the page of turns before the ones shown of the session `id`. */
export function readOlder(id: string): void {
  const feed = feeds?.of(id);
  if (feed) runDetached("feed.older", feed.older());
}
