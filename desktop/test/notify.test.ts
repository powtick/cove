// The main process's /notify (api.md §4.4, §5.1) and the system notifications it keeps (components §13):
// the event stream read as it arrives, one stream per domain kept while the hub has push on and the window is
// gone, the hub's list reconciled with Notification Center across reconnects and restarts.

import { describe, expect, test } from "bun:test";
import { LAN_RECHECK_MS, NOTIFY_HEARTBEAT_MS, type Posted } from "@cove/backend/ops";
import { DomainStore } from "../src/main/domains";
import { HubHttpError } from "../src/main/http";
import { Hub } from "../src/main/hub";
import { noticeText } from "../src/main/notices";
import { SseError, SseReader } from "../src/main/sse";
import icons from "../src/shared/notice-icons.json";
import { firstSentence } from "../src/shared/notice-text";
import strings from "../src/shared/strings.json";
import { FakeClock, FakeNet, FP, fakeNotices, fakeVault, HUB, info, memoryFile, NOTICE_STRINGS, recorder, SECRET } from "./hub-fakes";
import { Until } from "./hub-server";

const item = (id: string, over: Partial<Posted> = {}): Posted => ({ id, kind: "pending", session: "s1", title: "修复登录", device: "Mac mini", sound: true, ...over });

async function setup(file = memoryFile()) {
  const net = new FakeNet();
  const clock = new FakeClock();
  const rec = recorder();
  // Every write of the domain list pokes, so a test can wait for the domain to go.
  const listChanged = new Until();
  const list = memoryFile();
  const store = new DomainStore(
    {
      read: list.read,
      write: (text) => {
        list.write(text);
        listChanged.poke();
      },
    },
    fakeVault(),
  );
  const notices = fakeNotices(file);
  const hub = new Hub({
    store,
    net,
    clock,
    random: () => 0,
    appVersion: "0.1.0",
    client: () => ({ kind: "desktop", app_version: "0.1.0", device_name: "mac", platform: "macos", os_version: "26.1" }),
    notices: notices.board,
    emit: { state: (_hubId, state) => rec.state(state), frame: (_hubId, link, bytes) => rec.frame(link, bytes) },
  });
  store.add({ hub_id: HUB, name: "Studio", addrs: ["10.0.0.2:7443", "studio.example:7443"], fingerprint: FP });
  await store.saveCredential(HUB, SECRET, { client_id: "client-1" });
  /** The n-th selected stream (1-based), once its handlers can take events. */
  const nth = async (n: number) => {
    const started = () => net.notifyLinks.filter((link) => link.started);
    await net.changed.until(() => started().length >= n);
    const link = started()[n - 1];
    if (!link) throw new Error("no link");
    return link;
  };
  const notifyCalls = () => net.calls.filter((c) => c.startsWith("notify "));
  return { net, clock, rec, store, listChanged, notices, os: notices.os, hub, nth, notifyCalls };
}

describe("the event stream as it arrives", () => {
  test("events split anywhere, CRLF or LF, multi-line data, comments and a split multi-byte character", () => {
    const reader = new SseReader();
    const bytes = new TextEncoder().encode(': hello\r\nevent: posted\r\ndata: {"t":"修\r\ndata: 复"}\r\n\r\nevent:withdrawn\ndata:{}\n\ndata: plain\n\n');
    const events: ReturnType<SseReader["push"]> = [];
    for (let i = 0; i < bytes.length; i += 3) events.push(...reader.push(bytes.subarray(i, i + 3)));
    expect(events).toEqual([
      { event: "posted", data: '{"t":"修\n复"}' },
      { event: "withdrawn", data: "{}" },
      { event: "message", data: "plain" },
    ]);
  });

  test("a line that never ends breaks the stream", () => {
    const reader = new SseReader();
    expect(() => reader.push(new Uint8Array(1024 * 1024 + 1).fill(0x61))).toThrow(SseError);
  });
});

describe("what a notification says (components §13)", () => {
  test("pending cards report the request without naming the agent or showing a permission command", () => {
    const pending = (interactionKind: Posted["interaction_kind"], preview?: string, agent = "claude-code") => item("card", { agent, interaction_kind: interactionKind, preview });
    expect(noticeText(item("card", { interaction_kind: "permission", preview: "cat secret" }), NOTICE_STRINGS).body).toBe("请求运行一条命令");
    expect(noticeText(pending("permission", "cat secret"), NOTICE_STRINGS).body).toBe("请求运行一条命令");
    expect(noticeText(pending("question", "继续吗？"), NOTICE_STRINGS).body).toBe("提问：继续吗？");
    expect(noticeText(pending("form", "选择项目", "codex"), NOTICE_STRINGS).body).toBe("请求确认：选择项目");
    expect(noticeText(pending("form", undefined, "codex"), NOTICE_STRINGS).body).toBe("停在一个画面上");
    expect(noticeText(pending("plan_approval", "发布", "agy"), NOTICE_STRINGS).body).toBe("请求批准计划：发布");
    expect(noticeText(pending("question", "Continue?", "custom"), strings.en).body).toBe("Question: Continue?");
    expect(noticeText(pending("dialog", "  "), strings.en).body).toBe("Waiting at a screen");
    expect(noticeText(pending("plan_approval", "Ship"), strings.en).body).toBe("Plan approval requested: Ship");
    expect(noticeText(pending("permission", "cat secret"), strings.en).body).toBe("Request to run a command");
    expect(noticeText(pending("question"), NOTICE_STRINGS).body).toBe("待处理");
  });

  test("“Session title · Device”, then the question, the reply's first sentence or the error's line; the status name without a preview", () => {
    expect(noticeText(item("a", { preview: "允许运行 `git push`？" }), NOTICE_STRINGS)).toEqual({ title: "修复登录 · Mac mini", body: "允许运行 `git push`？" });
    expect(noticeText(item("b", { kind: "done", preview: "改好了。另外顺手修了测试" }), NOTICE_STRINGS).body).toBe("改好了。");
    expect(noticeText(item("c", { kind: "error", preview: "rate limited\nretry after 30 s" }), NOTICE_STRINGS).body).toBe("rate limited");
    expect(noticeText(item("exit", { kind: "error", preview: "the agent exited" }), NOTICE_STRINGS).body).toBe("无法继续：进程意外退出");
    expect(noticeText(item("exit", { kind: "error", preview: "the agent exited" }), strings.en).body).toBe("Couldn't continue: the process quit unexpectedly");
    const request = `input:${"a".repeat(64)}`;
    expect(noticeText(item("unsent", { kind: "error", request, preview: "the agent exited" }), strings.en).body).toBe(strings.en.errors.sendFailed);
    expect(noticeText(item("unsent", { kind: "error", request }), NOTICE_STRINGS).body).toBe(NOTICE_STRINGS.errors.sendFailed);
    expect(noticeText(item("err-empty", { kind: "error" }), NOTICE_STRINGS).body).toBe("本轮执行失败");
    expect(noticeText(item("err-empty", { kind: "error" }), strings.en).body).toBe("This turn failed");
    expect(noticeText(item("d", { kind: "done" }), NOTICE_STRINGS).body).toBe("已完成");
    expect(firstSentence("Fixed it. Tests pass too")).toBe("Fixed it.");
    expect(firstSentence("bumped to v1.2 and released")).toBe("bumped to v1.2 and released");
  });
});

describe("one /notify per domain while its hub has push on", () => {
  test("sync and updates attach the bundled PNG for known agents only", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n", { agent: "claude-code" }), item("none"), item("unknown", { agent: "custom" })] });
    expect(t.os.up.get("n")?.notice.icon).toBe(icons.marks.claude);
    for (const id of ["none", "unknown"]) expect(t.os.up.get(id)?.notice).not.toHaveProperty("icon");
    link.event("posted", item("n", { kind: "done", agent: "codex" }));
    expect(t.os.up.get("n")?.notice).toMatchObject({ icon: icons.marks.codex, silent: true });
    link.event("posted", item("failure", { kind: "error", agent: "agy" }));
    expect(t.os.up.get("failure")?.notice.icon).toBe(icons.marks.agy);
    for (const png of Object.values(icons.marks)) expect(png).toStartWith("data:image/png;base64,iVBORw0KGgo");
  });

  test("a dialog silently replaces the waiting text with the prompt and then the title", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    const dialog = item("screen", { agent: "codex", interaction_kind: "dialog" });
    link.event("sync", { items: [dialog] });
    expect(t.os.up.get(dialog.id)?.notice.body).toBe("停在一个画面上");
    link.event("posted", { ...dialog, preview: "请先核对目录。" });
    expect(t.os.up.get(dialog.id)?.notice.body).toBe("请求确认：请先核对目录。");
    link.event("posted", { ...dialog, preview: "信任这个目录？" });
    expect(t.os.up.get(dialog.id)?.notice.body).toBe("请求确认：信任这个目录？");
    expect(t.os.log).toEqual(["show screen", "show screen silent", "show screen silent"]);
  });

  test("push on opens the stream with the credential; the first sync shows what is up, with its sound", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    expect(t.notifyCalls()).toEqual([`notify 10.0.0.2:7443 ${SECRET}`, `notify studio.example:7443 ${SECRET}`]);
    expect(t.net.notifyLinks.filter((l) => !l.closed)).toEqual([link]);
    link.event("sync", { items: [item("n1", { preview: "继续吗？" }), item("n2", { kind: "done", sound: false })] });
    expect(t.os.log).toEqual(["show n1", "show n2 silent"]);
    expect(t.os.up.get("n1")?.notice).toEqual({ id: "n1", group: "s1", title: "修复登录 · Mac mini", body: "继续吗？", silent: false });
    // Push on again (another hello) changes nothing.
    t.hub.setPush(HUB, true);
    expect(t.notifyCalls()).toHaveLength(2);
  });

  test("only the selected stream delivers events; stop cancels an entire pending round", async () => {
    const t = await setup();
    const pending = Promise.withResolvers<true>();
    t.net.notifyAnswer = (addr) => (addr === "10.0.0.2:7443" ? pending.promise : true);
    t.hub.setPush(HUB, true);
    const live = await t.nth(1);
    expect(t.net.probes[0]?.signal?.aborted).toBe(true);
    pending.resolve(true);
    await t.net.changed.until(() => t.net.notifyLinks[1]?.closed === true);
    expect(t.net.notifyLinks[1]?.started).toBe(false);
    live.event("sync", { items: [item("n1")] });
    expect(t.os.ids()).toEqual(["n1"]);
    const retry = Promise.withResolvers<true>();
    t.net.notifyAnswer = () => retry.promise;
    t.hub.retryAll();
    await t.net.changed.until(() => t.notifyCalls().length === 4);
    expect(t.net.calls.filter((c) => c.startsWith("info ")).slice(-2)).toEqual(["info studio.example:7443", "info 10.0.0.2:7443"]);
    t.hub.setPush(HUB, false);
    retry.resolve(true);
    await t.net.changed.until(() => t.net.notifyLinks.length === 4 && t.net.notifyLinks.every((l) => l.closed));
    expect(t.net.notifyLinks.filter((l) => l.started)).toEqual([live]);
    expect(t.os.ids()).toEqual([]);
    expect(t.clock.pending()).toEqual([]);
  });

  test("a relay stream follows the window home and can return on its own while the window is closed", async () => {
    const t = await setup();
    const lan = "lan:1";
    const relay = "relay:1";
    let home = false;
    const probes: string[] = [];
    t.net.infoAnswer = (a) => (a === lan && !home ? new Error("offline") : info());
    Object.assign(t.net, {
      health: async ({ addr }: { addr: string }) => {
        probes.push(addr);
      },
    });
    t.hub.setAddrs(HUB, [lan, relay], true);
    t.hub.setPush(HUB, true);
    const remote = await t.nth(1);
    expect(t.notifyCalls()).toEqual([`notify ${relay} ${SECRET}`]);
    home = true;
    expect(t.clock.next()).toBe(LAN_RECHECK_MS);
    await t.nth(2);
    expect(remote.closed).toBe(true);
    expect(probes).toEqual([lan]);
    expect(t.notifyCalls().at(-1)).toBe(`notify ${lan} ${SECRET}`);
    home = false;
    t.hub.open(HUB);
    await t.nth(3);
    expect(t.notifyCalls().at(-1)).toBe(`notify ${relay} ${SECRET}`);
    t.hub.stop();
  });

  test("it goes where the window's connection is, and looks for an address itself only without one", async () => {
    const t = await setup();
    const infos = () => t.net.calls.filter((c) => c.startsWith("info ")).length;
    t.net.infoAnswer = (addr) => (addr === "10.0.0.2:7443" ? new Error("EHOSTUNREACH") : info());
    t.hub.open(HUB);
    await t.rec.changed.until(() => t.rec.last() === "connected");
    const before = infos();
    t.hub.setPush(HUB, true);
    const beside = await t.nth(1);
    expect([infos(), t.notifyCalls()]).toEqual([before, [`notify studio.example:7443 ${SECRET}`]]);

    // The window goes: the stream stays, and once it drops it finds the way on its own.
    t.hub.close(HUB);
    beside.end();
    t.clock.next();
    await t.nth(2);
    expect(infos()).toBe(before + 2);
    // From here on it is the stream that keeps the address.
    expect(await t.hub.uploadFile({ hub_id: HUB, name: "a", mime: "text/plain", bytes: new Uint8Array(1) })).toMatchObject({ ok: true });
    expect(infos()).toBe(before + 2);
  });

  test("a reconnect's sync closes what went meanwhile and shows only the new; nothing shown twice", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const first = await t.nth(1);
    first.event("sync", { items: [item("n1"), item("n2")] });
    first.end();
    expect(t.clock.pending()).toEqual([500]);
    t.clock.next();
    const second = await t.nth(2);
    second.event("sync", { items: [item("n2"), item("n3")] });
    expect(t.os.log).toEqual(["show n1", "show n2", "remove n1", "show n3"]);
    expect(t.os.ids()).toEqual(["n2", "n3"]);
  });

  test("a replacement goes in silently for the one it replaces; withdrawn ones close; ones it never showed are left alone", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n1")] });
    link.event("posted", item("n2", { previous_id: "n1", sound: false }));
    link.event("posted", item("n2", { preview: "换了一道题" }));
    link.event("withdrawn", { ids: ["n2", "elsewhere"] });
    expect(t.os.log).toEqual(["show n1", "remove n1", "show n2 silent", "show n2 silent", "remove n2"]);
  });

  test("clicking one opens its session, on its card", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n1", { interaction: "int-1", occurrence: "occ-2" }), item("n2", { session: "s2", kind: "done" })] });
    t.os.up.get("n1")?.open();
    t.os.up.get("n2")?.open();
    expect(t.notices.opened).toEqual([
      { hub_id: HUB, session: "s1", interaction: "int-1" },
      { hub_id: HUB, session: "s2" },
    ]);
  });

  test("sync and posted suppress background/subagent error alerts while keeping pending background locators", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    const background = { task: "inner", kind: "subagent", root_agent: "outer" };
    link.event("sync", {
      items: [item("ask", { background, interaction: "i", occurrence: "o" }), item("bg-sync-err", { kind: "error", background: { ...background, root_agent: "other" }, preview: "review" })],
    });
    link.event("posted", item("bg-posted-err", { kind: "error", background: { task: "review", kind: "shell" }, preview: "build failed" }));
    link.event("posted", item("turn-err", { kind: "error", preview: "provider timeout" }));
    expect(t.os.ids()).toEqual(["ask", "turn-err"]);
    for (const id of ["ask", "turn-err"]) t.os.up.get(id)?.open();
    expect(t.notices.opened).toEqual([
      { hub_id: HUB, session: "s1", interaction: "i", root_agent: "outer" },
      { hub_id: HUB, session: "s1" },
    ]);
    expect(noticeText(item("q", { background, preview: "continue?" }), NOTICE_STRINGS).body).toBe("continue?");
  });

  test("local send-failure notices deduplicate per input, honor sound, open the session, and withdraw cleanly", async () => {
    const t = await setup();
    const notice = {
      id: `local:send:${HUB}:inp-1`,
      hub_id: HUB,
      session: "s1",
      title: "修复登录",
      device: "Mac mini",
      agent: "codex",
      body: "没发出：Mac mini 离线",
      sound: true,
    };
    t.hub.showLocalNotice(notice);
    t.hub.showLocalNotice(notice);
    expect(t.os.ids()).toEqual([notice.id]);
    expect(t.os.log).toEqual([`show ${notice.id}`]);
    expect(t.os.up.get(notice.id)?.notice).toEqual({
      id: notice.id,
      group: "s1",
      title: "修复登录 · Mac mini",
      body: "没发出：Mac mini 离线",
      icon: icons.marks.codex,
      silent: false,
    });
    t.os.up.get(notice.id)?.open();
    expect(t.notices.opened).toEqual([{ hub_id: HUB, session: "s1" }]);
    t.hub.withdrawLocalNotices([notice.id]);
    expect(t.os.ids()).toEqual([]);
    // Silent local notice when sound preference is off; cleared when leaving domain.
    t.hub.showLocalNotice({ ...notice, id: `local:send:${HUB}:inp-2`, sound: false });
    expect(t.os.up.get(`local:send:${HUB}:inp-2`)?.notice.silent).toBe(true);
    await t.hub.leave(HUB);
    expect(t.os.ids()).toEqual([]);
  });

  test("the window going (or reloading) keeps the stream; push off closes it and what it showed", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n1")] });
    t.hub.closeAll();
    expect(link.closed).toBe(false);
    link.event("posted", item("n2"));
    expect(t.os.ids()).toEqual(["n1", "n2"]);
    t.hub.setPush(HUB, false);
    expect(link.closed).toBe(true);
    expect(t.os.ids()).toEqual([]);
    expect(t.clock.pending()).toEqual([]);
  });

  test("hub_restarting: the stream waits as after a failure, even after a long time up", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [] });
    t.clock.t += 60_000;
    link.event("_cove/connection/closing", { reason: "hub_restarting" });
    link.end();
    expect(t.notifyCalls()).toHaveLength(2);
    expect(t.clock.pending()).toEqual([500]);
    t.clock.next();
    await t.nth(2);
    // A stream that was up a long time and just dropped comes back at once.
    t.clock.t += 60_000;
    (await t.nth(2)).end();
    await t.nth(3);
    expect(t.notifyCalls()).toHaveLength(6);
  });

  test("credential_revoked on /notify: the domain leaves this App, its connection signs out, its notifications go", async () => {
    const t = await setup();
    t.hub.open(HUB);
    await t.rec.changed.until(() => t.rec.last() === "connected");
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n1")] });
    link.event("_cove/connection/closing", { reason: "credential_revoked" });
    expect(t.rec.states.at(-1)).toEqual({ kind: "signed_out", reason: "credential_revoked" });
    expect(t.store.get(HUB)).toBeUndefined();
    expect(t.os.ids()).toEqual([]);
    expect(link.closed).toBe(true);
    expect(t.clock.pending()).toEqual([]);
  });

  test("a 401 while connecting does the same, without a window", async () => {
    const t = await setup();
    t.net.notifyAnswer = () => new HubHttpError(401, "credential_revoked");
    t.hub.setPush(HUB, true);
    await t.listChanged.until(() => t.store.get(HUB) === undefined);
    expect(t.clock.pending()).toEqual([]);
    expect(t.notifyCalls()).toHaveLength(2);
  });

  test("409 module_disabled stops it, with what it showed, until push is on again; an address that fails is passed over", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n1")] });
    link.end();
    t.net.notifyAnswer = (addr) => (addr === "10.0.0.2:7443" ? new Error("ECONNREFUSED") : new HubHttpError(409, "module_disabled", { module: "push" }));
    t.clock.next();
    await t.os.changed.until(() => t.os.ids().length === 0);
    expect(t.notifyCalls().slice(2)).toEqual([`notify 10.0.0.2:7443 ${SECRET}`, `notify studio.example:7443 ${SECRET}`]);
    expect(t.clock.pending()).toEqual([]);
    t.net.notifyAnswer = () => true;
    t.hub.setPush(HUB, true);
    await t.nth(2);
  });

  test("what is not the contract's drops the link and connects again", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [{ id: "n1" }] });
    expect(link.closed).toBe(true);
    expect(t.os.log).toEqual([]);
    t.clock.next();
    await t.nth(2);
  });

  test("a notification that cannot be kept (the disk refuses it) drops the link and connects again; nothing is thrown", async () => {
    const file = memoryFile();
    let full = false;
    const t = await setup({
      ...file,
      write: (text) => {
        if (full) throw new Error("ENOSPC");
        file.write(text);
      },
    });
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    full = true;
    expect(() => link.event("posted", item("n1"))).not.toThrow();
    expect(link.closed).toBe(true);
    full = false;
    t.clock.next();
    (await t.nth(2)).event("sync", { items: [item("n1")] });
    expect(t.os.ids()).toEqual(["n1"]);
  });

  test("leaving the domain stops its stream and takes its notifications away", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    link.event("sync", { items: [item("n1")] });
    await t.hub.leave(HUB);
    expect(link.closed).toBe(true);
    expect(t.os.ids()).toEqual([]);
    t.hub.setPush(HUB, true);
    expect(t.notifyCalls()).toHaveLength(2);
  });

  test("waking up connects again at once: a stream that slept may be dead without a word", async () => {
    const t = await setup();
    t.hub.setPush(HUB, true);
    const link = await t.nth(1);
    t.hub.retryAll();
    expect(link.closed).toBe(true);
    await t.nth(2);
    expect(t.clock.pending()).toEqual([2 * NOTIFY_HEARTBEAT_MS]);
  });
});

describe("across a restart of the App", () => {
  test("what was shown before is not shown again: still up, it is taken over so a click opens; gone meanwhile, it is removed", async () => {
    const file = memoryFile();
    const before = await setup(file);
    before.hub.setPush(HUB, true);
    (await before.nth(1)).event("sync", { items: [item("n1"), item("n2")] });

    const after = await setup(file);
    after.os.earlier.add("n1");
    after.os.earlier.add("n2");
    after.hub.setPush(HUB, true);
    (await after.nth(1)).event("sync", { items: [item("n1", { interaction: "int-1" }), item("n3")] });
    expect(after.os.log).toEqual(["remove n2", "adopt n1", "show n3"]);
    after.os.up.get("n1")?.open();
    expect(after.notices.opened).toEqual([{ hub_id: HUB, session: "s1", interaction: "int-1" }]);
  });
});

test("only a synced stream reports computer input, even without a window, until push stops", async () => {
  const t = await setup();
  t.net.notifyAnswer = (addr) => (addr.startsWith("10.") ? new Error("down") : true);
  const timing = { notify_heartbeat_ms: 10000, presence_report_interval_ms: 3000, push_escalate_ms: 4000 };
  t.hub.setPush(HUB, true, timing);
  const first = await t.nth(1);
  t.hub.closeAll();
  t.hub.idle({ idle_ms: 4000, input: false });
  expect(t.net.posts).toEqual([]);
  first.event("sync", { items: [] });
  expect(t.net.posts).toEqual([{ addr: "studio.example:7443", credential: SECRET, active: false }]);
  t.hub.idle({ idle_ms: 0, input: true });
  t.hub.idle({ idle_ms: 0, input: true });
  await t.net.changed.until(() => t.net.posts.length === 2);
  expect(t.clock.next()).toBe(3000);
  await t.net.changed.until(() => t.net.posts.length === 3);
  expect(t.net.posts.map((p) => p.active)).toEqual([false, true, true]);
  first.text(":");
  expect(t.clock.next()).toBe(20000);
  expect(first.closed).toBe(true);
  t.clock.next();
  const second = await t.nth(2);
  expect(t.net.posts.length).toBe(3);
  second.event("sync", { items: [] });
  expect(t.net.posts.at(-1)?.active).toBe(true);
  expect(t.net.posts.length).toBe(4);
  t.hub.setPush(HUB, false);
  expect(t.clock.pending()).toEqual([]);
});
