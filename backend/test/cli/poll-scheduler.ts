import type { TimerHandle } from "../../src/platform/clock.js";
import { CLI_WAIT_POLL_INTERVAL_MS } from "../../src/shared/constants.js";
import { FakeScheduler } from "../node/helpers.js";

/** The CLI has its own clock. Only a poll delay requested after the list replies can advance it. */
export class CliPollScheduler extends FakeScheduler {
  #poll = Promise.withResolvers<number>();

  override scheduleOnce(fn: () => void, delayMs: number): TimerHandle {
    const timer = super.scheduleOnce(fn, delayMs);
    // The CLI also arms a longer RPC timeout while a request is in flight.
    if (delayMs <= CLI_WAIT_POLL_INTERVAL_MS) this.#poll.resolve(delayMs);
    return timer;
  }

  /** The delay the command armed for its next poll, or `undefined` when it finishes first. */
  nextPoll<T>(command: Promise<T>): Promise<number | undefined> {
    return Promise.race([command.then(() => undefined), this.#poll.promise]);
  }

  async finish<T>(command: Promise<T>): Promise<T> {
    let left = 20_000;
    for (;;) {
      const delay = await this.nextPoll(command);
      if (delay === undefined) return command;
      if (delay > left) throw new Error("CLI polls exceeded the fake-time budget");
      left -= delay;
      this.#poll = Promise.withResolvers<number>();
      await this.advanceBy(delay);
    }
  }
}
