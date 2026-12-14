// What the main process hands the window's page (cove:// links, clicked notifications): straight to a page
// that has loaded, else kept for the next one that does. Every load counts, a reload and a window opened again
// too, so nothing waits for a page that never comes.

type Send = (channel: string, value: unknown) => void;

export class PageInbox {
  readonly #waiting: [string, unknown][] = [];
  #send: Send | undefined;

  /** A page finished loading: what waited goes to it, and what comes later goes at once. */
  loaded(send: Send): void {
    this.#send = send;
    for (const [channel, value] of this.#waiting.splice(0)) send(channel, value);
  }

  /** The page is loading again, or its window is gone: what comes now waits. */
  unloaded(): void {
    this.#send = undefined;
  }

  post(channel: string, value: unknown): void {
    if (this.#send) this.#send(channel, value);
    else this.#waiting.push([channel, value]);
  }
}
