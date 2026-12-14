import { expect } from "bun:test";
import { type Cursor, CursorSchema, isJsonObject, type JsonObject, type JsonValue, JsonValueSchema, METHODS } from "@agent-bridge/protocol";
import * as z from "zod";

import { ChangedParamsSchema, OPS, type OpSpec, opMethod, TOPICS, type Topic, type TopicSpec, WatchResultSchema } from "../../src/ops/index.js";
import { type ContractPeer, type ContractTarget, readResult, rpc } from "./case.js";
import { ids, serviceKey } from "./fixtures.js";
import { type TopicFixture, type TopicStep, topicFixtures } from "./topic-fixtures.js";

const readCursor = z.object({ cursor: CursorSchema });
const notification = z.object({ jsonrpc: z.literal("2.0"), id: z.never().optional(), method: z.string(), params: JsonValueSchema.optional() });
const ops: Readonly<Record<string, OpSpec>> = OPS;
const topics: Readonly<Record<Topic, TopicSpec>> = TOPICS;
const methods: Readonly<Record<string, { result: z.ZodType }>> = METHODS;

export interface Subscriber {
  readonly peer: ContractPeer;
  readonly call: ReturnType<typeof rpc>;
}
export const subscriber = (peer: ContractPeer): Subscriber => ({ peer, call: rpc(peer) });

export function contains(actual: JsonValue | undefined, expected: JsonValue): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every((item) => actual.some((value) => contains(value, item)));
  if (isJsonObject(expected)) return isJsonObject(actual) && Object.entries(expected).every(([key, item]) => Object.hasOwn(actual, key) && contains(actual[key], item));
  return actual === expected;
}

type Change = { readonly raw: JsonObject; readonly cursor: Cursor };

export function changes(peer: ContractPeer, topic: Topic, key?: string): Change[] {
  return peer.drain().flatMap((frame): Change[] => {
    const n = notification.parse(frame);
    if (n.method !== opMethod("changed")) return [];
    const c = ChangedParamsSchema.parse(n.params);
    if (!isJsonObject(n.params)) throw new Error("expected notification parameters");
    expect(c.topic).toBe(topic);
    expect(n.params.key).toBe(key);
    if (topic === "services") expect(JSON.stringify(n.params)).not.toContain(serviceKey);
    return [{ raw: n.params, cursor: c.cursor }];
  });
}

function topicRef(topic: Topic, key?: string): JsonObject {
  return { topic, ...(key === undefined ? {} : { key }) };
}

export async function watch(client: Subscriber, topic: Topic, after?: Cursor, key?: string, live?: boolean) {
  const params = { ...topicRef(topic, key), ...(after === undefined ? {} : { after }), ...(live === undefined ? {} : { live }) };
  const { subscriptions } = readResult(await client.call(opMethod("watch"), { subscriptions: [params] }), WatchResultSchema);
  expect(subscriptions).toHaveLength(1);
  const row = subscriptions[0];
  if (row === undefined) throw new Error("no subscription acknowledgement");
  expect(row.topic).toBe(topic);
  expect(row.key).toBe(key);
  return row;
}

export async function unwatch(client: Subscriber, topic: Topic, key?: string) {
  const reply = await client.call(opMethod("unwatch"), { subscriptions: [topicRef(topic, key)] });
  expect(reply.error).toBeUndefined();
  expect(reply.result).toEqual({});
}

async function start(client: Subscriber, topic: Topic, fixture: TopicFixture): Promise<Cursor> {
  const initial = topics[topic].initial;
  let after: Cursor | undefined;
  if (initial !== undefined) {
    const op = ops[initial];
    if (op === undefined) throw new Error(`missing initial operation ${initial}`);
    const reply = await client.call(opMethod(initial), fixture.key === undefined ? {} : { task: fixture.key });
    readResult(reply, op.result);
    expect(contains(reply.result, fixture.initial)).toBe(true);
    after = readCursor.parse(reply.result).cursor;
  }

  const row = await watch(client, topic, after, fixture.key);
  expect(row.reset).toBe(false);
  const snapshots = changes(client.peer, topic, fixture.key);
  if (after !== undefined) {
    expect(snapshots).toHaveLength(0);
    expect(row.cursor).toEqual(after);
    return after;
  }
  expect(snapshots).toHaveLength(1);
  const snapshot = snapshots[0];
  if (snapshot === undefined) throw new Error("the initial snapshot was not pushed");
  expect(contains(snapshot.raw, fixture.initial)).toBe(true);
  return snapshot.cursor;
}

async function apply(target: ContractTarget, writer: Subscriber, step: TopicStep): Promise<void> {
  const action = step.action;
  if ("device" in action) {
    if (target.sendNode === undefined) throw new Error("the selected topic requires the target to dispatch node messages");
    await target.sendNode(action.device, action.message);
    return;
  }
  const method = action.method;
  const schema = method.startsWith("_cove/") ? ops[method.slice("_cove/".length)]?.result : methods[method]?.result;
  if (schema === undefined) throw new Error(`unknown action ${method}`);
  readResult(await writer.call(method, action.params), schema);
}

/** A second client subscribing gets its own snapshot; the first one sees nothing new. */
export async function exerciseTopicSnapshot(target: ContractTarget, topic: Topic): Promise<void> {
  const fixture = topicFixtures[topic];
  const client = subscriber(await target.open("owner"));
  try {
    await start(client, topic, fixture);
    const recipient = subscriber(await target.open("owner"));
    try {
      await start(recipient, topic, fixture);
      expect(changes(client.peer, topic, fixture.key)).toHaveLength(0);
    } finally {
      await recipient.peer.close();
    }
  } finally {
    await client.peer.close();
  }
}

export function continuous(events: readonly Change[], from: Cursor): Cursor {
  expect(events.length).toBeGreaterThan(0);
  let last = from;
  for (const event of events) {
    expect(event.cursor).toEqual({ epoch: from.epoch, seq: last.seq + 1 });
    last = event.cursor;
  }
  return last;
}

function observe(peer: ContractPeer, topic: Topic, fixture: TopicFixture, expected: JsonObject): Change[] {
  const events = changes(peer, topic, fixture.key);
  expect(events.some((entry) => contains(entry.raw, expected))).toBe(true);
  if (topic === "device_resources") {
    for (const event of events) {
      expect(event.raw.value).toBeDefined();
      if (!isJsonObject(event.raw.value)) throw new Error("expected a resource map");
      expect(Object.keys(event.raw.value)).toEqual([ids.personalDevice]);
    }
  }
  return events;
}

/** Compare replay to what a companion connection actually received while the first one was disconnected. */
export async function exerciseTopic(target: ContractTarget, topic: Topic, input: "all" | "client" = "all"): Promise<void> {
  const fixture = topicFixtures[topic];
  const steps = input === "client" ? fixture.clientSteps : fixture.steps;
  if (steps === undefined) throw new Error(`no client actions are defined for ${topic}`);
  const replays = topics[topic].initial !== undefined;
  const writer = subscriber(await target.open("owner"));
  try {
    const from = await start(writer, topic, fixture);
    const reader = subscriber(await target.open("owner"));
    let last: Cursor;
    try {
      const readerCursor = await start(reader, topic, fixture);
      if (replays) expect(readerCursor).toEqual(from);
      await apply(target, writer, steps[0]);
      const current = observe(writer.peer, topic, fixture, steps[0].change);
      expect(changes(reader.peer, topic, fixture.key)).toEqual(current);
      last = continuous(current, from);
    } finally {
      await reader.peer.close();
    }

    await apply(target, writer, steps[1]);
    const missed = observe(writer.peer, topic, fixture, steps[1].change);
    const lastMissed = continuous(missed, last);

    const rejoined = subscriber(await target.open("owner"));
    try {
      const resumed = await watch(rejoined, topic, last, fixture.key);
      const received = changes(rejoined.peer, topic, fixture.key);
      if (replays) {
        expect(resumed.reset).toBe(false);
        expect(received).toEqual(missed);
        expect(continuous(received, last)).toEqual(lastMissed);
      } else {
        const latest = fixture.latest;
        if (latest === undefined) throw new Error("the non-replaying topic must specify the latest full snapshot");
        expect(received).toHaveLength(1);
        expect(received.some((change) => contains(change.raw, latest))).toBe(true);
      }
      await unwatch(rejoined, topic, fixture.key);
      if (replays) {
        const stale = await watch(rejoined, topic, { epoch: last.epoch + 1, seq: last.seq }, fixture.key);
        expect(stale.reset).toBe(true);
        expect(stale.cursor.epoch).toBe(last.epoch);
      }
    } finally {
      await rejoined.peer.close();
    }
  } finally {
    await writer.peer.close();
  }
}
