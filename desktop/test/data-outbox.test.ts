import { describe, expect, spyOn, test } from "bun:test";
import { PROVIDER_EXAMPLES, type ServiceSwitchReceipt } from "@cove/backend/ops";
import { type UploadableAttachment, uploadAttachments } from "../src/renderer/src/data/attachments-ops";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { useOpsState } from "../src/renderer/src/data/ops-state";
import {
  clearDomainOutgoing,
  dropOutgoing,
  expireOutgoing,
  type Outgoing,
  outgoingOf,
  rememberFirst,
  resendOutgoing,
  retryInput,
  submitOutgoing,
  watchOutgoing,
} from "../src/renderer/src/data/outbox";
import { sendPrompt } from "../src/renderer/src/data/session-actions";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { attached, drafts, dropDrafts } from "../src/renderer/src/detail/drafts";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

/** The mock hub's idle and working sample sessions, on the Mac mini; the plan one is on the build machine (tools/mock-hub/src/seed.ts). */
const IDLE = "0190a8f0-0000-7000-8000-000000000204";
const WORKING = "0190a8f0-0000-7000-8000-000000000203";
const ON_BUILD = "0190a8f0-0000-7000-8000-000000000208";

async function setup(session: string) {
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const clock = new StepClock();
  const runtime = startHubData({ bridge, clock, version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  feed.open(HUB_ID, session);
  await wire.settle();
  const deps = { runtime, now: clock.now, upload: (hubId: string, files: readonly UploadableAttachment[]) => uploadAttachments(hubId, files, bridge.uploadFile) };
  watchOutgoing(deps);
  const key = scoped(HUB_ID, session);
  const view = () => {
    const { snapshot: snap, switches } = feed.store.getState();
    if (!snap) throw new Error("no snapshot");
    return timelineOf(snap, { hubId: HUB_ID, deviceName: () => "", switches, outgoing: outgoingOf(key) }).transcript;
  };
  return { wire, deps, key, view, feed };
}

const message = (text: string, n: number): Outgoing => ({
  id: `0190a8f0-0000-7000-8000-00000000a0${String(n).padStart(2, "0")}`,
  text,
  files: [],
  whenBusy: "queue",
  at: "2026-12-11T09:00:00.000Z",
});

const prompts = (methods: readonly string[]) => methods.filter((m) => m === "session/prompt").length;

test("only a delivered first receipt starts thinking while the user_message is still on its way", async () => {
  const h = await setup(IDLE);
  const o = message("new conversation", 90);
  for (const state of ["queued", "sending", "delivered"] as const) {
    rememberFirst(h.key, o, { input_id: o.id, replayed: false, state }, h.deps.now);
    expect(h.view().turns.at(-1)?.text).toBe(o.text);
    expect(h.view().working).toEqual(state === "delivered" ? { kind: "think", since: new Date(h.deps.now()).toISOString() } : undefined);
  }
  dropOutgoing(h.key, o.id);
});

test("a later pending prompt keeps the previous delivery's thinking clock until its user_message arrives", async () => {
  const h = await setup(IDLE);
  const first = message("first", 91);
  const since = new Date(h.deps.now()).toISOString();
  rememberFirst(h.key, first, { input_id: first.id, state: "delivered", replayed: false }, h.deps.now);
  const next = submitOutgoing(h.deps, h.key, message("then", 92));
  const pending = h.view();
  await h.wire.settle();
  await next;
  dropOutgoing(h.key, first.id);
  expect(pending.turns.at(-1)?.text).toBe("then");
  expect(pending.working).toEqual({ kind: "think", since });
});

describe("sent while the hub is out of reach (states.md §2)", () => {
  test("in the grace it shows as sent and goes once the link is back, once", async () => {
    const h = await setup(IDLE);
    h.wire.drop();
    await h.wire.settle();
    await submitOutgoing(h.deps, h.key, message("while it was away", 1));
    expect(h.view().turns.at(-1)).toMatchObject({ text: "while it was away", sending: true });
    expect(h.view().working).toBeUndefined();
    expect(prompts(h.wire.methods)).toBe(0);

    h.wire.connect();
    await h.wire.settle();
    expect(prompts(h.wire.methods)).toBe(1);
    expect(outgoingOf(h.key)).toEqual([]);
    const sent = h.view().turns.filter((t) => t.text === "while it was away");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.sending).toBeUndefined();
  });

  test("the grace over first: it is unsent, is not sent when the link is back, and Resend sends it, as itself", async () => {
    const h = await setup(IDLE);
    h.wire.drop();
    await h.wire.settle();
    await submitOutgoing(h.deps, h.key, message("too late", 2));
    expireOutgoing(HUB_ID);
    expect(h.view().turns.at(-1)?.unsent?.code).toBe("delivery_timeout");
    expect(h.view().working).toBeUndefined();

    h.wire.connect();
    await h.wire.settle();
    expect(prompts(h.wire.methods)).toBe(0);

    const id = outgoingOf(h.key)[0]?.id ?? "";
    const again = resendOutgoing(h.deps, h.key, id);
    await h.wire.settle();
    await again;
    expect(prompts(h.wire.methods)).toBe(1);
    expect(outgoingOf(h.key)).toEqual([]);
  });
});

describe("the domain gone (left or unpaired) while a message waits for it", () => {
  test("it is not kept, and not sent should the domain come back", async () => {
    const h = await setup(IDLE);
    h.wire.drop();
    await h.wire.settle();
    await submitOutgoing(h.deps, h.key, message("never mind", 3));
    clearDomainOutgoing("another-hub");
    expect(outgoingOf(h.key)).toHaveLength(1);
    clearDomainOutgoing(HUB_ID);
    expect(outgoingOf(h.key)).toEqual([]);

    h.wire.connect();
    await h.wire.settle();
    expect(prompts(h.wire.methods)).toBe(0);
  });
});

describe("refused when it was sent: it stays as an unsent bubble saying why (states.md §1)", () => {
  test("a device still offline after five minutes leaves one unsent bubble that can be deleted", async () => {
    const h = await setup(ON_BUILD);
    h.wire.hub.setScenario("offline-node");
    const retryClock = new StepClock();
    const sent = submitOutgoing({ ...h.deps, retryClock }, h.key, message("are you there", 4));
    await h.wire.settle();
    expect(outgoingOf(h.key)[0]?.unsent).toBeUndefined();
    retryClock.advance(300_000);
    await sent;
    expect(h.view().turns.at(-1)).toMatchObject({ text: "are you there", unsent: { code: "host_unreachable" } });

    dropOutgoing(h.key, message("", 4).id);
    expect(h.view().turns.some((t) => t.text === "are you there")).toBe(false);
  });

  test("a non-retryable busy refusal stays one bubble, without a second dispatch", async () => {
    const h = await setup(WORKING);
    const busy = { ...message("not now", 5), whenBusy: "reject" as const };
    const sent = submitOutgoing(h.deps, h.key, busy);
    await h.wire.settle();
    await sent;
    expect(h.view().turns.at(-1)).toMatchObject({ text: "not now", unsent: { code: "not_idle", id: busy.id, canRetry: false } });
    expect(outgoingOf(h.key).map((o) => o.id)).toEqual([busy.id]);

    const again = resendOutgoing(h.deps, h.key, busy.id);
    await h.wire.settle();
    await again;
    expect(prompts(h.wire.methods)).toBe(1);
    expect(h.view().turns.filter((t) => t.text === "not now")).toEqual([expect.objectContaining({ unsent: { code: "not_idle", id: busy.id, canRetry: false } })]);
  });
});

test("shows the new turn before uploading, holds later drafts on error and drains them once, in order, after a retry", async () => {
  const h = await setup(IDLE);
  const upload = Promise.withResolvers<never>();
  const first = message("first", 6);
  const send = submitOutgoing({ ...h.deps, upload: () => upload.promise }, h.key, first);
  expect(h.view().turns.at(-1)).toMatchObject({ text: first.text, key: `input:${first.id}` });
  expect(prompts(h.wire.methods)).toBe(0);
  await submitOutgoing(h.deps, h.key, message("second", 7));
  upload.reject(new CoveError("timed_out"));
  await send;
  expect(h.view().turns.at(-1)?.unsent).toEqual({ code: "timed_out", id: first.id });
  await submitOutgoing(h.deps, h.key, message("third", 8));
  expect(
    outgoingOf(h.key)
      .filter((o) => o.queued)
      .map((o) => o.text),
  ).toEqual(["second", "third"]);
  expect(prompts(h.wire.methods)).toBe(0);
  const again = resendOutgoing(h.deps, h.key, first.id);
  await resendOutgoing(h.deps, h.key, first.id);
  await h.wire.settle();
  await again;
  expect(prompts(h.wire.methods)).toBe(3);
  expect(
    h
      .view()
      .turns.slice(-3)
      .map((t) => t.text),
  ).toEqual(["first", "second", "third"]);
  expect(outgoingOf(h.key)).toEqual([]);
});

test("leaving a domain during upload cancels the send", async () => {
  const h = await setup(IDLE);
  const upload = Promise.withResolvers<[]>();
  const send = submitOutgoing({ ...h.deps, upload: () => upload.promise }, h.key, message("left", 9));
  clearDomainOutgoing(HUB_ID);
  upload.resolve([]);
  await send;
  expect(prompts(h.wire.methods)).toBe(0);
  expect(outgoingOf(h.key)).toEqual([]);
});

test("a first input without an acceptance receipt stays on the created session as one retriable bubble", async () => {
  const h = await setup(IDLE);
  const o = message("first input", 10);
  rememberFirst(h.key, o, undefined, h.deps.now);
  expect(h.view().turns.at(-1)).toMatchObject({ text: o.text, unsent: { id: o.id, code: "delivery_unknown" } });
  const again = resendOutgoing(h.deps, h.key, o.id);
  await h.wire.settle();
  await again;
  expect(h.view().turns.filter((t) => t.text === o.text)).toEqual([expect.objectContaining({ key: `input:${o.id}` })]);
  expect(prompts(h.wire.methods)).toBe(1);
});

test("losing the link after dispatch doesn't auto-replay; a manual retry keeps the original input id and attachment refs", async () => {
  const h = await setup(IDLE);
  const o = message("attached", 11);
  const part = { type: "attachment", ref: "file/ready", name: "report.csv" } as const;
  let uploads = 0;
  const deps = {
    ...h.deps,
    upload: async () => {
      uploads++;
      return [part];
    },
  };
  const submit = submitOutgoing(deps, h.key, o);
  // Let the upload resolve. Disconnect after the request has left the renderer but before the mock reads it.
  await Promise.resolve();
  expect(prompts(h.wire.methods)).toBe(1);
  h.wire.drop();
  await h.wire.settle();
  await submit;
  expect(h.view().turns.at(-1)?.unsent?.id).toBe(o.id);
  h.wire.connect();
  await h.wire.settle();
  expect(prompts(h.wire.methods)).toBe(1);
  const retry = resendOutgoing(deps, h.key, o.id);
  await h.wire.settle();
  await retry;
  const requests = h.wire.requests.filter((r) => r.method === "session/prompt").map((r) => r.params);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[1]).toMatchObject({ input_id: o.id, parts: [{ type: "text", text: o.text }, part] });
  expect(uploads).toBe(1);
  expect(h.view().turns.filter((t) => t.key === `input:${o.id}`)).toHaveLength(1);
});

test("a rejected prompt retries before the next and uploads only once", async () => {
  const h = await setup(IDLE);
  const link = h.deps.runtime.link(HUB_ID);
  if (!link) throw new Error("missing link");
  const clock = new StepClock();
  let uploads = 0;
  const deps = {
    ...h.deps,
    retryClock: clock,
    upload: async () => {
      uploads++;
      return [];
    },
  };
  const rpc = spyOn(link, "command").mockRejectedValueOnce(new CoveError("store_failed", {}, true));
  try {
    const first = message("keep", 95);
    const send = submitOutgoing(deps, h.key, first);
    await h.wire.settle();
    expect(outgoingOf(h.key)[0]?.unsent).toBeUndefined();
    expect(rpc).toHaveBeenCalledTimes(1);
    await submitOutgoing(deps, h.key, message("next", 96));
    expect(outgoingOf(h.key)[1]?.queued).toBe(true);
    expect(uploads).toBe(1);
    clock.advance(1000);
    await h.wire.settle();
    await send;
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
    expect(prompts(h.wire.methods)).toBe(2);
    expect(uploads).toBe(2);
    expect(h.view().turns.filter((t) => t.text === first.text)).toHaveLength(1);
  } finally {
    rpc.mockRestore();
  }
});

test("recovery ends at the retry deadline and leaves a single ordinary unsent message", async () => {
  const h = await setup(IDLE);
  const link = h.deps.runtime.link(HUB_ID);
  if (!link) throw new Error("missing link");
  const retryClock = new StepClock();
  const rpc = spyOn(link, "command").mockRejectedValue(new CoveError("store_failed", {}, true));
  try {
    const first = message("expire", 97);
    const send = submitOutgoing({ ...h.deps, retryClock }, h.key, first);
    await h.wire.settle();
    retryClock.advance(300_000);
    await send;
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(outgoingOf(h.key)).toMatchObject([{ id: first.id, unsent: "store_failed" }]);
    dropOutgoing(h.key, first.id);
  } finally {
    rpc.mockRestore();
  }
});

test("deleting a failed prompt sends nothing and the remaining queue can be released explicitly", async () => {
  const h = await setup(IDLE);
  const first = message("discard", 12);
  await submitOutgoing(
    {
      ...h.deps,
      upload: async () => {
        throw new CoveError("timed_out");
      },
    },
    h.key,
    first,
  );
  const next = message("keep", 13);
  await submitOutgoing(h.deps, h.key, next);
  dropOutgoing(h.key, first.id);
  await h.wire.settle();
  expect(prompts(h.wire.methods)).toBe(0);
  expect(outgoingOf(h.key)).toEqual([{ ...next, queued: true, paused: true }]);
  const release = resendOutgoing(h.deps, h.key, next.id);
  await h.wire.settle();
  await release;
  expect(prompts(h.wire.methods)).toBe(1);
  expect(h.view().turns.at(-1)?.text).toBe(next.text);
});

test("a late user message resolves a missing receipt and releases the local queue without retyping the first prompt", async () => {
  const h = await setup(IDLE);
  const first = message("received", 15);
  const next = message("then", 16);
  rememberFirst(h.key, first, undefined, h.deps.now);
  await submitOutgoing(h.deps, h.key, next);
  expect(prompts(h.wire.methods)).toBe(0);
  // Supply the missing event as a delivery from the bridge outside this window's outbox.
  const delivery = sendPrompt(h.deps.runtime, h.key, [{ type: "text", text: first.text }], { inputId: first.id, whenBusy: "queue" });
  await h.wire.settle();
  await delivery;
  expect(prompts(h.wire.methods)).toBe(2);
  expect(
    h
      .view()
      .turns.slice(-2)
      .map((t) => t.key),
  ).toEqual([`input:${first.id}`, `input:${next.id}`]);
  expect(outgoingOf(h.key)).toEqual([]);
});

test("an accepted failure waits for the bridge revision and retry sends one conditional resume, never a second prompt", async () => {
  const h = await setup(IDLE);
  const o = message("already accepted", 14);
  rememberFirst(h.key, o, { state: "failed", input_id: o.id, replayed: true }, h.deps.now);
  expect(h.view().turns.at(-1)?.unsent).toMatchObject({ id: o.id, canRetry: false });
  await resendOutgoing(h.deps, h.key, o.id);
  const first = retryInput(h.deps.runtime, h.feed, h.key, o.id, 3);
  await retryInput(h.deps.runtime, h.feed, h.key, o.id, 3);
  await h.wire.settle();
  await first;
  expect(prompts(h.wire.methods)).toBe(0);
  expect(h.wire.requests.filter((r) => r.method === "input/resume")).toEqual([{ method: "input/resume", params: { session: IDLE, retry: { input_id: o.id, expected_rev: 3 } } }]);
  clearDomainOutgoing(HUB_ID);
});

test("a stale retry refreshes the matching subscription without guessing a new revision", async () => {
  const h = await setup(IDLE);
  const link = h.deps.runtime.link(HUB_ID);
  if (!link) throw new Error("missing domain link");
  const before = h.wire.methods.filter((m) => m === "session/subscribe").length;
  const resume = spyOn(link, "command").mockRejectedValueOnce(new CoveError("stale_request"));
  try {
    await retryInput(h.deps.runtime, h.feed, h.key, message("stale", 17).id, 2);
    await h.wire.settle();
    expect(resume.mock.calls.filter(([req]) => req.method === "input/resume")).toHaveLength(1);
    expect(h.wire.methods.filter((m) => m === "session/subscribe")).toHaveLength(before + 1);
    expect(prompts(h.wire.methods)).toBe(0);
  } finally {
    resume.mockRestore();
    clearDomainOutgoing(HUB_ID);
  }
});

test.each(["receipt", "snapshot"])("only the first prompt consumes the pending switch when its %s arrives before the session update", async (confirmation) => {
  clearDomainOutgoing(HUB_ID);
  const h = await setup(IDLE);
  const link = h.deps.runtime.link(HUB_ID);
  if (!link) throw new Error("missing domain link");
  const model = PROVIDER_EXAMPLES.model.name;
  const pending = { service: "provider", model };
  const prompt = (n: number, selection = pending) => {
    const o = message("next", n);
    return { ...o, switching: { pending: selection, model, text: o.text, files: [] } };
  };
  const first = prompt(81);
  const second = prompt(82);
  // Keep the same pending_switch snapshot in the submit callback until both prompts have left.
  const command = confirmation === "receipt" ? spyOn(link, "command").mockResolvedValueOnce({ state: "delivered", input_id: first.id, replayed: false }) : undefined;
  try {
    const send = submitOutgoing(h.deps, h.key, first);
    await h.wire.settle();
    await send;
    expect(outgoingOf(h.key)).toHaveLength(confirmation === "receipt" ? 1 : 0);
    expect(h.view().turns.some((t) => t.switched)).toBe(false);
    const next = submitOutgoing(h.deps, h.key, second);
    const queued = outgoingOf(h.key).find((o) => o.id === second.id);
    await h.wire.settle();
    await next;
    expect(h.view().turns.some((t) => t.switched)).toBe(false);
    expect(queued?.switching).toBeUndefined();
    const later = prompt(83, { ...pending });
    const again = submitOutgoing(h.deps, h.key, later);
    expect(outgoingOf(h.key).at(-1)?.switching?.pending).toBe(later.switching.pending);
    await h.wire.settle();
    await again;
  } finally {
    command?.mockRestore();
    clearDomainOutgoing(HUB_ID);
  }
});

test("a topic moving refusal restores text and files without an automatic resend or a duplicate bubble", async () => {
  clearDomainOutgoing(HUB_ID);
  const h = await setup(IDLE);
  const link = h.deps.runtime.link(HUB_ID);
  if (!link) throw new Error("missing link");
  const files = [{ name: "plan.png", size: 3, image: true }];
  const sent = { ...message("handover notes", 87), files, parts: [{ type: "text" as const, text: "handover notes" }] };
  const rpc = spyOn(link, "command").mockRejectedValueOnce(new CoveError("conflict", { reason: "topic_moving" }, true));
  try {
    const pending = submitOutgoing(h.deps, h.key, sent);
    drafts.set(h.key, "next line");
    await pending;
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(drafts.get(h.key)).toBe("handover notes\nnext line");
    expect(useOpsState.getState().errors[h.key]).toBe("send_failed");
    expect(attached.get(h.key)).toEqual(files);
    expect(outgoingOf(h.key)).toEqual([]);
    expect(h.view().turns.some((t) => t.text === sent.text)).toBe(false);
    const retry = submitOutgoing(h.deps, h.key, message(sent.text, 88));
    await h.wire.settle();
    await retry;
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(useOpsState.getState().errors[h.key]).toBeUndefined();
    expect(h.view().turns.at(-1)?.text).toBe(sent.text);
  } finally {
    rpc.mockRestore();
    dropDrafts(HUB_ID);
    clearDomainOutgoing(HUB_ID);
  }
});

test("a switch rejected on the first prompt restores the draft and original image without an unsent duplicate", async () => {
  clearDomainOutgoing(HUB_ID);
  const h = await setup(IDLE);
  const provider = Object.values(h.deps.runtime.store.getState().domains[HUB_ID]?.data.providers ?? {})[0];
  if (!provider) throw new Error("missing provider");
  const model = PROVIDER_EXAMPLES.model.name;
  const pick = h.wire.hub.callOp("session/switch_service", { session: IDLE, service: provider.id, model, effort: "high" });
  expect(pick.ok).toBe(true);
  expect(h.wire.hub.callOp("provider/remove", { provider: provider.id }).ok).toBe(true);
  await h.wire.settle();
  const text = "check the switch";
  const files = [{ name: "a.png", size: 2, image: true }];
  const delivery = submitOutgoing(h.deps, h.key, { ...message(text, 80), switching: { pending: { service: provider.id, model, effort: "high" }, text, files, model } });
  expect(h.view().turns.some((t) => t.text === text)).toBe(false);
  await h.wire.settle();
  await delivery;
  expect(prompts(h.wire.methods)).toBe(1);
  expect(outgoingOf(h.key)).toEqual([]);
  expect(h.view().turns.some((t) => t.text === text)).toBe(false);
  expect(drafts.get(h.key)).toBe(text);
  expect(attached.get(h.key)).toEqual(files);
  expect(h.view().switchFailures).toMatchObject([{ input: message(text, 80).id }]);
  const retry = submitOutgoing(h.deps, h.key, message(text, 81));
  await h.wire.settle();
  await retry;
  expect(h.view().turns.at(-1)?.key).toBe(`input:${message(text, 81).id}`);
  expect(h.view().switchFailures).toHaveLength(1);
  dropDrafts(HUB_ID);
  clearDomainOutgoing(HUB_ID);
});

test.each(["command_interactive", "command_unknown", "capability_missing"])("a final %s refusal leaves the next prompt free to consume its switch", async (reason) => {
  clearDomainOutgoing(HUB_ID);
  const h = await setup(IDLE);
  const link = h.deps.runtime.link(HUB_ID);
  if (!link) throw new Error("missing link");
  const cmd = { ...message("/model", 84), command: { name: "model" } };
  const model = PROVIDER_EXAMPLES.model.name;
  const pending = { service: "provider", model };
  const next = { ...message("after command", 85), switching: { pending, model, text: "after command", files: [] } };
  const rejected = Promise.withResolvers<never>();
  const rpc = spyOn(link, "command").mockReturnValueOnce(rejected.promise);
  try {
    const first = submitOutgoing(h.deps, h.key, cmd);
    await submitOutgoing(h.deps, h.key, next);
    expect(outgoingOf(h.key).at(-1)?.switching).toEqual(next.switching);
    rejected.reject(new CoveError(reason, {}, false));
    await h.wire.settle();
    await first;
    expect(h.view().turns.find((t) => t.text === cmd.text)?.unsent).toEqual({ id: cmd.id, code: reason, canRetry: false });
    expect(prompts(h.wire.methods)).toBe(1);
    await resendOutgoing(h.deps, h.key, cmd.id);
    expect(rpc.mock.calls.filter(([req]) => req.method === "session/command")).toHaveLength(1);
    const later = submitOutgoing(h.deps, h.key, message("last", 86));
    dropOutgoing(h.key, cmd.id);
    await h.wire.settle();
    await later;
    expect(prompts(h.wire.methods)).toBe(2);
    expect(outgoingOf(h.key)).toEqual([]);
  } finally {
    rpc.mockRestore();
    clearDomainOutgoing(HUB_ID);
  }
});

test("a model switch follows its user message across devices, history pages and reconnects, independent of delivery", async () => {
  clearDomainOutgoing(HUB_ID);
  const h = await setup(IDLE);
  const history = () => h.wire.methods.filter((m) => m === "_cove/session/switch_history").length;
  expect(history()).toBe(1);
  const provider = Object.values(h.deps.runtime.store.getState().domains[HUB_ID]?.data.providers ?? {})[0];
  if (!provider) throw new Error("missing provider");
  const model = PROVIDER_EXAMPLES.model.name;
  expect(h.wire.hub.callOp("session/switch_service", { session: IDLE, service: provider.id, model, effort: "high" }).ok).toBe(true);
  await h.wire.settle();
  const o = message("switch here", 91);
  const sending = submitOutgoing(h.deps, h.key, o);
  await h.wire.settle();
  await sending;
  expect(history()).toBe(2);
  const saved = h.feed.store.getState().switches;
  expect(saved).toMatchObject([{ input_id: o.id, outcome: "switched" }]);
  const record = saved[0];
  const snapshot = h.feed.store.getState().snapshot;
  if (!snapshot || !record) throw new Error("missing switch");
  const success = { model: `${model} high`, at: record.at };
  const stamps = () => h.view().turns.flatMap((turn) => turn.switched ?? []);
  expect(stamps()).toEqual([success]);
  const view = (history: typeof saved) => timelineOf(snapshot, { hubId: HUB_ID, deviceName: () => "", switches: history }).transcript;
  expect(view([]).turns.at(-1)?.switched).toEqual(success);
  const failed: ServiceSwitchReceipt = { ...record, id: "other", input_id: "other-input", outcome: "failed", reason: "service_removed" };
  expect(view([record, record, failed, failed]).switchFailures).toMatchObject([{ reason: "service_removed", input: "other-input" }]);
  expect(view([failed]).switchFailures?.[0]?.previous).toBeUndefined();
  expect(view([{ ...failed, restored: { service: null, model: "previous" } }]).switchFailures?.[0]?.previous).toBe("previous");
  clearDomainOutgoing(HUB_ID);
  h.wire.drop();
  h.wire.connect();
  await h.wire.settle();
  expect(history()).toBe(3);
  expect(stamps()).toEqual([success]);
  h.feed.close();
  h.feed.open(HUB_ID, IDLE);
  await h.wire.settle();
  expect(history()).toBe(4);
  expect(stamps()).toEqual([success]);
});
