// The sessions on screen, over their domains' links: one feed (feed.ts) for each, whichever pages show it.

import type { ClientOutput } from "@agent-bridge/client";
import { createStore, type StoreApi } from "zustand/vanilla";
import { SessionFeed } from "./feed";
import { type FeedHost, FeedMemory } from "./feed-memory";
import { scoped } from "./view";

/** A session the window shows, and whether its terminal is wanted with it. */
export interface Shown {
  readonly hubId: string;
  readonly id: string;
  readonly terminal: boolean;
}

/** A feed for each session the window shows, by its scoped id; one that several places show is subscribed once. */
export class SessionFeeds {
  readonly store: StoreApi<ReadonlyMap<string, SessionFeed>> = createStore<ReadonlyMap<string, SessionFeed>>()(() => new Map());
  readonly #host: FeedHost;
  readonly #memory: FeedMemory;

  constructor(host: FeedHost) {
    this.#host = host;
    this.#memory = new FeedMemory(host);
  }

  /** Lets go of the sessions no longer shown, then opens the others (their terminals, when asked). */
  show(shown: readonly Shown[]): void {
    const wanted = new Map<string, Shown>();
    for (const one of shown) {
      const key = scoped(one.hubId, one.id);
      wanted.set(key, { ...one, terminal: one.terminal || wanted.get(key)?.terminal === true });
    }
    const was = this.store.getState();
    const gone = [...was].filter(([key]) => !wanted.has(key));
    for (const [, feed] of gone) feed.dispose();
    const now = new Map([...wanted.keys()].map((key) => [key, was.get(key) ?? new SessionFeed(this.#host, this.#memory)]));
    if (gone.length > 0 || now.size !== was.size) this.store.setState(now, true);
    for (const [key, one] of wanted) now.get(key)?.open(one.hubId, one.id, one.terminal);
  }

  /** The feed of a session on screen, by its scoped id. */
  of(key: string): SessionFeed | undefined {
    return this.store.getState().get(key);
  }

  onEngine(hubId: string, output: ClientOutput): void {
    for (const feed of this.store.getState().values()) feed.onEngine(hubId, output);
  }

  expectFork(hubId: string, id: string, turns: number): void {
    this.#memory.expectFork(hubId, id, turns);
  }

  confirmedRewind(hubId: string, id: string, epoch: number, turns: readonly string[]): void {
    const feed = this.of(scoped(hubId, id));
    if (feed) feed.confirmedRewind(hubId, id, epoch, turns);
    else this.#memory.rewound(hubId, id, epoch, turns);
  }

  refresh(hubId: string, id: string): void {
    this.of(scoped(hubId, id))?.refresh(hubId, id);
  }
}
