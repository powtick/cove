import { expect, test } from "bun:test";
import type { JsonValue } from "@agent-bridge/protocol";
import { BackgroundPages, detailRevision } from "../src/renderer/src/data/background-pages";
import { PAGE_LIMIT, type Requester } from "../src/renderer/src/data/cove";
import { CoveError } from "../src/renderer/src/data/link";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { backgroundFixture, context } from "./background-fixture";

type Reply = JsonValue | CoveError | Promise<JsonValue>;

function reader(replies: Reply[], monitor = false) {
  const requests: Parameters<Requester["request"]>[] = [];
  const link: Requester = {
    async request(method, params) {
      requests.push([method, params]);
      const reply = replies.shift();
      if (reply instanceof CoveError) throw reply;
      if (reply === undefined) throw new Error("unexpected page");
      return reply;
    },
  };
  const pages = new BackgroundPages(() => ({ link, id: "session" }), "target", monitor);
  return { pages, requests, state: pages.store.getState };
}

test("task output remains ANSI, oldest first, with no refresh while reading older lines", async () => {
  const ansi = "\x1b[31mfailed\x1b[0m";
  const { pages, requests, state } = reader([{ items: ["four", ansi], next: "page" }, { items: ["two", ""] }, { items: ["fresh"] }]);
  await pages.refresh();
  await pages.follow(false);
  await pages.refresh();
  expect(requests).toHaveLength(1);
  await Promise.all([pages.older(), pages.older()]);
  expect(state().lines.map((l) => l.text)).toEqual(["", "two", ansi, "four"]);
  expect(requests).toEqual([
    ["_cove/session/task_output", { session: "session", task: "target", limit: PAGE_LIMIT }],
    ["_cove/session/task_output", { session: "session", task: "target", limit: PAGE_LIMIT, after: "page" }],
  ]);
  await pages.follow(true);
  expect(requests.at(-1)?.[1]?.after).toBeUndefined();
  expect(state().lines).toEqual([{ text: "fresh" }]);
});

test("monitor events retain optional times and order across pages; a failed page retries in the same direction", async () => {
  const timed = { at: "2026-12-05T10:12:00Z", text: "new" };
  const { pages, requests, state } = reader([{ items: [timed], next: "cursor" }, new CoveError("connection_lost"), { items: [{ text: "old" }] }], true);
  await pages.refresh();
  expect(requests[0]?.[0]).toBe("_cove/session/monitor_events");
  await pages.older();
  expect(state().error).toEqual({ code: "connection_lost", after: "cursor" });
  await pages.retry();
  expect(requests[2]).toEqual(requests[1]);
  expect(state().lines).toEqual([{ text: "old" }, timed]);
});

test("expired cursors discard old lines and restart once, even if the head is invalid", async () => {
  for (const monitor of [true, false]) {
    const { pages, requests, state } = reader(
      [{ items: [monitor ? { text: "stale" } : "stale"], next: "expired" }, new CoveError("invalid_params"), new CoveError("invalid_params"), { items: [] }],
      monitor,
    );
    await pages.refresh();
    await pages.older();
    expect(requests.map((r) => r[1]?.after)).toEqual([undefined, "expired", undefined]);
    expect(state().lines).toEqual([]);
    expect(state().error?.code).toBe("invalid_params");
    await pages.retry();
    expect(requests[3]?.[1]?.after).toBeUndefined();
    expect(state().error).toBeUndefined();
  }
});

test("a stale read cannot replace a new revision or restart after the popover closes", async () => {
  const delay = Promise.withResolvers<JsonValue>();
  const late = Promise.withResolvers<JsonValue>();
  const { pages, requests, state } = reader([delay.promise, { items: ["current"], next: "cursor" }, late.promise]);
  const old = pages.refresh();
  await pages.refresh();
  delay.resolve({ items: ["older"] });
  await old;
  expect(state().lines).toEqual([{ text: "current" }]);
  const loading = pages.older();
  pages.close();
  late.reject(new CoveError("invalid_params"));
  await loading;
  expect(requests).toHaveLength(3);
  expect(state().lines).toEqual([{ text: "current" }]);
});

test("tool revisions and monitor counts invalidate only their own output", async () => {
  const work = timelineOf((await backgroundFixture()).snapshot(), context).work!;
  const task = work.byId.get("serve")!;
  const monitor = work.byId.get("ci")!;
  const initial = detailRevision(work, task);
  const before = detailRevision(work, monitor);
  work.items.find((i) => i.id === task.tool_call)!.rev++;
  expect(detailRevision(work, task)).not.toBe(initial);
  expect(detailRevision(work, monitor)).toBe(before);
  monitor.events = 100;
  expect(detailRevision(work, monitor)).not.toBe(before);
});

test("scrolling up while a refresh is in flight keeps the old page and cursor until returning to the end", async () => {
  const flight = Promise.withResolvers<JsonValue>();
  const { pages, state } = reader([{ items: ["first"], next: "kept" }, flight.promise, { items: ["latest"] }]);
  await pages.refresh();
  const refresh = pages.refresh();
  await pages.follow(false);
  flight.resolve({ items: ["too early"] });
  await refresh;
  expect(state().lines).toEqual([{ text: "first" }]);
  expect(state().next).toBe("kept");
  expect(state().loading).toBe(false);
  await pages.follow(true);
  expect(state().lines).toEqual([{ text: "latest" }]);
});
