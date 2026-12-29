import { describe, expect, test } from "bun:test";
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";
import { DEFAULT_MODULES, DomainSchema, PROVIDER_EXAMPLES } from "@cove/backend/ops";
import { MOCK_DEFAULTS, type ScenarioName } from "@cove/mock-hub";
import type { ChangedParams, Requester } from "../src/renderer/src/data/cove";
import { changedOf } from "../src/renderer/src/data/cove";
import { CoveError, DomainLink } from "../src/renderer/src/data/link";
import { admit, applyChange, type Change, type DomainData, DomainSync, EMPTY, SYNCED } from "../src/renderer/src/data/sync";
import { runDetached } from "../src/shared/detached";
import { MockWire, StepClock, settle } from "./data-wire";

/** A domain's sync on a mock hub: the link, the data as the store would keep it, and every write. */
function setup(scenarios: ScenarioName[] = [], pageLimit?: number) {
  const wire = new MockWire(scenarios);
  let data: DomainData = EMPTY;
  const writes: Change[][] = [];
  const failures: [string, string][] = [];
  const phases: [string, string][] = [];
  let sync: DomainSync | undefined;
  const link = new DomainLink({
    transport: wire.transport(),
    clock: new StepClock(),
    version: "0.1.0",
    emit: (event) => {
      if (event.kind === "ready") runDetached("sync.ready", sync?.ready(DEFAULT_MODULES));
      if (event.kind === "down") sync?.down();
      if (event.kind === "notification" && event.method === "_cove/changed") {
        const change = changedOf(event.params);
        if (change) sync?.changed(change);
      }
    },
  });
  sync = new DomainSync({
    link,
    get: () => data,
    set: (next, changes) => {
      data = next;
      writes.push([...changes]);
    },
    failed: (topic, error) => {
      failures.push([topic, error.name]);
    },
    phase: (topic, phase) => phases.push([topic, phase]),
    ...(pageLimit === undefined ? {} : { pageLimit }),
  });
  wire.attach(
    (n, bytes) => link.onFrame(n, bytes),
    (state) => link.onState(state),
  );
  const op = (name: Parameters<typeof wire.hub.callOp>[0], params: unknown) => {
    const result = wire.hub.callOp(name, params);
    if (!result.ok) throw new Error(result.error.name);
    return result.result as JsonObject;
  };
  return { wire, link, sync, op, failures, writes, phases, data: () => data };
}

const lists = (methods: readonly string[]) => methods.filter((m) => m.endsWith("/list") || m === "_cove/domain/get");

describe("keeping a domain's lists", () => {
  test("the first link reads every list whole, then subscribes from the cursor each read gave", async () => {
    const { wire, sync, data, phases } = setup();
    wire.connect();
    await wire.settle();
    expect(lists(wire.methods).sort()).toEqual([
      "_cove/device/list",
      "_cove/domain/get",
      "_cove/inbox/list",
      "_cove/plugin/list",
      "_cove/provider/list",
      "_cove/session/list",
      "_cove/task/list",
      "_cove/topic/list",
      "_cove/worktree/list",
    ]);
    const d = data();
    expect(Object.keys(d.sessions).length).toBeGreaterThan(0);
    expect(d.devices[MOCK_DEFAULTS.deviceMiniId]?.name).toBeString();
    expect(Object.keys(d.workspaces).length).toBeGreaterThan(0);
    expect(d.domain?.name).toBeString();
    for (const t of SYNCED) {
      expect(d.cursors[t]).toBeDefined();
      expect(sync.phase(t)).toBe("live");
      expect(phases).toContainEqual([t, "live"]);
    }
    expect(Object.keys(d.resources).length).toBeGreaterThan(0);
  });

  test("the services cursor advances when only a model changes and removes the deleted provider", async () => {
    const { wire, op, data } = setup();
    wire.connect();
    await wire.settle();
    const name = "Provider for lists";
    op("provider/create", { request_id: "add", name, agent: PROVIDER_EXAMPLES.agent, config_text: PROVIDER_EXAMPLES.env });
    await wire.settle();
    const before = data();
    const p = Object.values(before.providers).find((v) => v.name === name);
    if (!p) throw new Error("provider change missing");
    expect(p.config_text).not.toContain(PROVIDER_EXAMPLES.api_key);
    op("model/create", { request_id: "model", provider: p.id, ...PROVIDER_EXAMPLES.model });
    await wire.settle();
    expect(data().providers).not.toBe(before.providers);
    expect(data().providers[p.id]).toEqual(p);
    expect(data().cursors.services?.seq).toBe((before.cursors.services?.seq ?? 0) + 1);
    op("provider/remove", { provider: p.id });
    await wire.settle();
    expect(data().providers[p.id]).toBeUndefined();
  });

  test("a plugin's change arrives with its topic and a removed one goes", async () => {
    const { wire, op, data } = setup();
    wire.connect();
    await wire.settle();
    const linear = Object.values(data().plugins).find((plugin) => plugin.key === "linear");
    if (!linear) throw new Error("plugin missing");
    op("plugin/update", { plugin: linear.id, version: linear.version, enabled: false });
    await wire.settle();
    expect(data().plugins[linear.id]?.state).toBe("disabled");
    op("plugin/remove", { plugin: linear.id });
    await wire.settle();
    expect(data().plugins[linear.id]).toBeUndefined();
  });

  test("lists longer than a page are read page by page", async () => {
    const { wire, data } = setup(["many-sessions"], 25);
    wire.connect();
    await wire.settle();
    expect(wire.methods.filter((m) => m === "_cove/session/list").length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(data().sessions).length).toBeGreaterThan(60);
  });

  test("changes while connected apply in order, each once", async () => {
    const { wire, op, data, writes } = setup();
    wire.connect();
    await wire.settle();
    const before = writes.length;
    op("domain/rename", { name: "First" });
    op("domain/rename", { name: "Second" });
    const device = data().devices[MOCK_DEFAULTS.deviceMiniId];
    op("device/rename", { device: MOCK_DEFAULTS.deviceMiniId, name: "Renamed mini", version: device?.version });
    await wire.settle();
    expect(data().domain?.name).toBe("Second");
    expect(data().devices[MOCK_DEFAULTS.deviceMiniId]?.name).toBe("Renamed mini");
    expect(writes.slice(before).flat()).toEqual([
      { topic: "domain", replace: true },
      { topic: "domain", replace: true },
      { topic: "devices", upserts: [MOCK_DEFAULTS.deviceMiniId], removes: [] },
    ]);
  });

  test("a new link refreshes the domain and replays other topics from their cursors, nothing twice", async () => {
    const { wire, op, data, writes, link } = setup();
    wire.connect();
    await wire.settle();
    const at = data().cursors;
    wire.drop();
    expect(link.ready).toBe(false);
    op("domain/rename", { name: "While away" });
    const device = data().devices[MOCK_DEFAULTS.deviceMiniId];
    op("device/rename", { device: MOCK_DEFAULTS.deviceMiniId, name: "Mini away", version: device?.version });
    const session = Object.values(data().sessions)[0];
    if (!session) throw new Error("no session in the sample");
    op("session/mark_seen", { session: session.summary.id, seen_at: "2030-01-01T00:00:00Z" });
    const listed = lists(wire.methods).length;
    const written = writes.length;
    wire.connect();
    await wire.settle();
    expect(lists(wire.methods).slice(listed)).toEqual(["_cove/domain/get"]);
    expect(data().domain?.name).toBe("While away");
    expect(data().devices[MOCK_DEFAULTS.deviceMiniId]?.name).toBe("Mini away");
    expect(data().sessions[session.summary.id]?.seen_at).toBe("2030-01-01T00:00:00Z");
    expect(
      writes
        .slice(written)
        .flat()
        .map((c) => c.topic)
        .sort(),
    ).toEqual(["devices", "domain", "sessions"]);
    expect(data().cursors.domain?.seq).toBe((at.domain?.seq ?? 0) + 1);
    expect(data().cursors.devices?.seq).toBe((at.devices?.seq ?? 0) + 1);
  });

  test("when the hub cannot replay (`reset`) the topic is read again", async () => {
    const { wire, op, data } = setup();
    wire.connect();
    await wire.settle();
    wire.drop();
    wire.hub.setScenario("replay-reset");
    op("domain/rename", { name: "After restart" });
    const listed = lists(wire.methods).length;
    wire.connect();
    await wire.settle();
    expect(lists(wire.methods).length).toBe(listed + SYNCED.length);
    expect(data().domain?.name).toBe("After restart");
    expect(data().cursors.domain?.epoch).toBe(2);
  });

  test("the live samples are not kept across a lost link", async () => {
    const { wire, data } = setup();
    wire.connect();
    await wire.settle();
    expect(Object.keys(data().resources).length).toBeGreaterThan(0);
    wire.drop();
    expect(data().resources).toEqual({});
  });

  test("a node that goes offline, or a device that goes, loses its live sample", async () => {
    const { wire, data } = setup();
    wire.connect();
    await wire.settle();
    const sampled = Object.values(data().devices).filter((d) => d.id in data().resources);
    const [off, gone, kept] = sampled;
    if (!off?.node || !gone || !kept) throw new Error("the sample has fewer than three sampled devices");
    const seq = (data().cursors.devices?.seq ?? 0) + 1;
    const [next] = applyChange(data(), {
      topic: "devices",
      cursor: { epoch: data().cursors.devices?.epoch ?? 1, seq },
      upserts: [{ ...off, node: { ...off.node, online: false } }],
      removes: [gone.id],
    });
    expect(Object.keys(next.resources).sort()).toEqual(
      sampled
        .slice(2)
        .map((d) => d.id)
        .sort(),
    );
    // One that is only a client now (no node role, not the hub) has none either.
    const { node: _node, ...client } = kept;
    const [after] = applyChange(next, { topic: "devices", cursor: { epoch: data().cursors.devices?.epoch ?? 1, seq: seq + 1 }, upserts: [{ ...client, is_hub: false }], removes: [] });
    expect(kept.id in after.resources).toBe(false);
  });
});

describe("the order of changes", () => {
  const cur = (seq: number, epoch = 1) => ({ epoch, seq });

  test("the next one applies; one seen is a duplicate; one past a hole, or of another epoch, is a gap", () => {
    expect(admit(cur(4), cur(5))).toBe("apply");
    expect(admit(cur(4), cur(4))).toBe("duplicate");
    expect(admit(cur(4), cur(2))).toBe("duplicate");
    expect(admit(cur(4), cur(6))).toBe("gap");
    expect(admit(cur(4), cur(5, 2))).toBe("gap");
    expect(admit(undefined, cur(1))).toBe("gap");
  });

  /** A hub that answers lists and watches from a script, so changes can come out of order. */
  function scripted(script: { reset?: () => boolean; omit?: boolean } = {}) {
    const calls: [string, JsonObject][] = [];
    /** Methods whose answers wait until released, one by one in order. */
    const holding = new Set<string>();
    const held: (() => void)[] = [];
    const seen: DomainData[] = [];
    const failures: [string, string][] = [];
    let domainSeq = 3;
    const link: Requester = {
      request: async (method: string, params: JsonObject = {}): Promise<JsonValue> => {
        calls.push([method, params]);
        if (holding.has(method)) await new Promise<void>((resolve) => held.push(resolve));
        const cursor = { epoch: 1, seq: domainSeq };
        if (method === "_cove/domain/get") return { domain: DOMAIN_JSON, cursor };
        if (method.endsWith("/list")) return { items: [], cursor: { epoch: 1, seq: 0 } };
        if (method === "_cove/watch") {
          const asked = Array.isArray(params.subscriptions) ? params.subscriptions : [];
          const subs = asked.map((s) => {
            const topic = isJsonObject(s) ? String(s.topic) : "";
            return { topic, cursor: topic === "domain" ? cursor : { epoch: 1, seq: 0 }, reset: topic === "domain" && (script.reset?.() ?? false) };
          });
          return { subscriptions: script.omit ? subs.filter((x) => x.topic !== "domain") : subs };
        }
        throw new CoveError("not_found");
      },
    };
    let data: DomainData = EMPTY;
    const set = (next: DomainData) => {
      data = next;
      seen.push(next);
    };
    const failed = (topic: string, error: CoveError) => {
      failures.push([topic, error.name]);
    };
    const sync = new DomainSync({ link, get: () => data, set, failed, phase: () => undefined });
    const change = (seq: number, name: string): ChangedParams => ({ topic: "domain", cursor: { epoch: 1, seq }, value: { ...DOMAIN, name } });
    return {
      calls,
      holding,
      /** Lets the oldest held answer go. */
      release: () => held.shift()?.(),
      seen,
      failures,
      sync,
      change,
      data: () => data,
      setSeq: (n: number) => {
        domainSeq = n;
      },
    };
  }

  test("a duplicate is dropped; a gap subscribes again from the last one applied", async () => {
    const h = scripted();
    await h.sync.ready(DEFAULT_MODULES);
    expect(h.data().cursors.domain).toEqual({ epoch: 1, seq: 3 });
    h.sync.changed(h.change(4, "four"));
    h.sync.changed(h.change(4, "four again"));
    expect(h.data().domain?.name).toBe("four");
    const watches = h.calls.filter(([m]) => m === "_cove/watch").length;
    // The hub is at 6 by now: the watch's reply says so (api.md §4.1), and the cursor kept stays at 4.
    h.setSeq(6);
    h.sync.changed(h.change(6, "six"));
    expect(h.data().domain?.name).toBe("four");
    await settle([]);
    expect(h.data().cursors.domain).toEqual({ epoch: 1, seq: 4 });
    const again = h.calls.filter(([m]) => m === "_cove/watch");
    expect(again).toHaveLength(watches + 1);
    expect(again.at(-1)?.[1]).toEqual({ subscriptions: [{ topic: "domain", after: { epoch: 1, seq: 4 } }] });
    // The hub replays 5 and 6 after the watch.
    h.sync.changed(h.change(5, "five"));
    h.sync.changed(h.change(6, "six"));
    expect(h.data().domain?.name).toBe("six");
    expect(h.data().cursors.domain).toEqual({ epoch: 1, seq: 6 });
  });

  test("a `reset` drops what was kept of the topic, cursor and all, before it is read again", async () => {
    let resets = 0;
    const h = scripted({ reset: () => resets-- > 0 });
    await h.sync.ready(DEFAULT_MODULES);
    h.seen.length = 0;
    resets = 1;
    h.setSeq(6);
    h.sync.changed(h.change(6, "six"));
    await settle([]);
    expect(h.seen[0]?.domain).toBeUndefined();
    expect(h.seen[0]?.cursors.domain).toBeUndefined();
    expect(h.data().domain?.name).toBe(DOMAIN.name);
    expect(h.data().cursors.domain).toEqual({ epoch: 1, seq: 6 });
    expect(h.sync.phase("domain")).toBe("live");
  });

  test("a change of a kept topic that does not read is answered by reading the topic again; one that never reads fails it", async () => {
    const h = scripted();
    await h.sync.ready(DEFAULT_MODULES);
    const reads = () => h.calls.filter(([m]) => m === "_cove/domain/get").length;
    const before = reads();
    h.sync.malformed("domain");
    await settle([]);
    expect(reads()).toBe(before + 1);
    expect(h.sync.phase("domain")).toBe("live");
    for (let i = 0; i < 3; i++) {
      h.sync.malformed("domain");
      await settle([]);
    }
    expect(h.failures).toEqual([["domain", "reset_loop"]]);
    expect(h.sync.phase("domain")).toBe("idle");
    // A topic this version does not keep is not its business.
    h.sync.malformed("tasks");
    await settle([]);
    expect(h.failures).toHaveLength(1);
  });

  test("a catch-up's answer that comes after a read took over is dropped: the topic stays where the read is", async () => {
    const h = scripted();
    await h.sync.ready(DEFAULT_MODULES);
    h.holding.add("_cove/watch");
    h.holding.add("_cove/domain/get");
    h.sync.changed(h.change(9, "nine")); // a gap: a catch-up's watch goes out, and waits
    await settle([]);
    expect(h.sync.phase("domain")).toBe("catching_up");
    h.sync.malformed("domain"); // a read takes over, and waits
    await settle([]);
    expect(h.sync.phase("domain")).toBe("listing");
    h.release(); // the catch-up's watch answers late
    await settle([]);
    expect(h.sync.phase("domain")).toBe("listing");
    h.holding.clear();
    h.release(); // the read answers; its own watch then goes through
    await settle([]);
    expect(h.sync.phase("domain")).toBe("live");
    expect(h.failures).toEqual([]);
  });

  test("a new link starts the counts over: what went wrong on the last one is not held against it", async () => {
    const h = scripted();
    await h.sync.ready(DEFAULT_MODULES);
    for (let i = 0; i < 3; i++) {
      h.sync.malformed("domain");
      await settle([]);
    }
    h.sync.down();
    await h.sync.ready(DEFAULT_MODULES);
    h.sync.malformed("domain");
    await settle([]);
    expect(h.failures).toEqual([]);
    expect(h.sync.phase("domain")).toBe("live");
  });

  test("the same gap again and again reads the topic whole instead of catching up forever", async () => {
    const h = scripted();
    await h.sync.ready(DEFAULT_MODULES);
    const reads = () => h.calls.filter(([m]) => m === "_cove/domain/get").length;
    const before = reads();
    for (let i = 0; i < 3; i++) {
      h.sync.changed(h.change(9, "nine"));
      await settle([]);
    }
    expect(reads()).toBe(before + 1);
  });

  test("a watch answer that leaves a topic out is bad_response, and the topic is not left catching up", async () => {
    const h = scripted({ omit: true });
    await h.sync.ready(DEFAULT_MODULES);
    expect(h.failures.map(([, name]) => name)).toContain("bad_response");
    expect(h.sync.phase("domain")).not.toBe("catching_up");
  });

  test("changes that come while a list is being read are left to the watch after it", async () => {
    const h = scripted();
    const ready = h.sync.ready(DEFAULT_MODULES);
    h.sync.changed(h.change(4, "early"));
    await ready;
    expect(h.data().domain?.name).toBe(DOMAIN.name);
    expect(h.data().cursors.domain?.seq).toBe(3);
  });

  test("work begun on a link that went is dropped", async () => {
    const h = scripted();
    const ready = h.sync.ready(DEFAULT_MODULES);
    h.sync.down();
    await ready;
    expect(h.data().domain).toBeUndefined();
    for (const t of SYNCED) expect(h.sync.phase(t)).toBe("idle");
  });
});

/** A domain as the contract has it, from the mock hub's sample: as JSON on the wire, and as read. */
const DOMAIN_JSON: JsonObject = (() => {
  const got = new MockWire().hub.callOp("domain/get", {});
  if (!got.ok || !isJsonObject(got.result) || !isJsonObject(got.result.domain)) throw new Error("no domain in the sample");
  return got.result.domain;
})();
const DOMAIN = DomainSchema.parse(DOMAIN_JSON);
