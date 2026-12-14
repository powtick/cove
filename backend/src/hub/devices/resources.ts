// Latest resource samples and how often nodes send them (docs/architecture/api.md §4.2 `device_resources`):
// only the newest sample per device is kept, in memory; nodes report every 5 s while any connection watches the
// topic with `live: true`, otherwise every 60 s. Pure: the caller pushes the changes and tells nodes the new rate.

import { RESOURCES_INTERVAL_S, RESOURCES_LIVE_INTERVAL_S } from "../../shared/constants.js";
import type { Resources } from "../../shared/schemas/device.js";

export class ResourceBoard {
  readonly #latest = new Map<string, Resources>();
  readonly #live = new Set<string>();

  /** Keeps a device's newest sample; returns what to push (`{ [device]: sample }`). */
  record(device: string, sample: Resources): Record<string, Resources> {
    this.#latest.set(device, sample);
    return { [device]: sample };
  }

  /** The node went offline or was removed: its sample is no longer shown. */
  forget(device: string): void {
    this.#latest.delete(device);
  }

  get(device: string): Resources | undefined {
    return this.#latest.get(device);
  }

  /** Everything, for a new subscription (the topic does not replay). */
  snapshot(): Record<string, Resources> {
    return Object.fromEntries(this.#latest);
  }

  /** A connection subscribed, changed `live`, or unsubscribed (`live: false`). Returns the new rate when it changed. */
  setLive(connection: string, live: boolean): number | undefined {
    const before = this.intervalS;
    if (live) this.#live.add(connection);
    else this.#live.delete(connection);
    return this.intervalS === before ? undefined : this.intervalS;
  }

  /** Seconds between samples nodes should use now (`welcome.resources_interval_s`, `resources_rate`). */
  get intervalS(): number {
    return this.#live.size > 0 ? RESOURCES_LIVE_INTERVAL_S : RESOURCES_INTERVAL_S;
  }
}
