import { describe, expect, test } from "bun:test";
import type { Store } from "@agent-bridge/bridge";

import { MemoryStore, storeSuite } from "../src/index.js";

describe("the memory store keeps the storage rules", () => {
  for (const c of storeSuite(() => new MemoryStore())) test(c.name, c.run);
});

test("the suite catches a store that breaks them", async () => {
  /** Accepts any seq and hands out its own objects. */
  class Careless extends MemoryStore {
    readonly #raw: Parameters<Store["appendRaw"]>[1][] = [];
    override appendRaw(_session: string, record: Parameters<Store["appendRaw"]>[1]) {
      this.#raw.push(record);
      return Promise.resolve();
    }
    override readRaw() {
      return Promise.resolve(this.#raw);
    }
  }
  const failed: string[] = [];
  for (const c of storeSuite(() => new Careless())) {
    await c.run().catch(() => failed.push(c.name));
  }
  expect(failed).toEqual([
    "seq must strictly increase per session and stream",
    "ranges are inclusive and open ends unbounded",
    "the head says where every stream ends, with the file cursors",
    "what the store gives back is its own copy: changing it, or what was appended, changes nothing stored",
    "a session nothing was stored for reads as empty",
    "volume: 2000 raw records, events and terminal entries in one session read back by range",
    "writes to many sessions at once keep every session's order; of two appends with the same seq one is refused",
  ]);
});
