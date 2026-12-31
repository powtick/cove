import { describe, expect, test } from "bun:test";
import {
  attentionOf,
  buildTree,
  closeSession,
  connectionOf,
  createSession,
  markSeen,
  mostUrgent,
  restoreNeeds,
  restoreSession,
  type Snapshot,
  setPhase,
  withConnection,
} from "../../design/fixtures/attention.js";
import sampleJson from "../../design/fixtures/sample.json";
import en from "../../design/strings/en.json";
import { aroundSlot, dateTime, errorSentence, makeT, relativeTime, runTimer } from "../../design/strings/format.js";
import zh from "../../design/strings/zh.json";

const sample = sampleJson as Snapshot;
const groupKeys = (snap: Snapshot) => buildTree(snap).groups.map((g) => g.key);
const sessionIds = (snap: Snapshot) => buildTree(snap).groups.flatMap((g) => g.branches.flatMap((b) => b.sessions.map((s) => s.session.id)));

describe("attention", () => {
  test("five states from phase and seen time", () => {
    const base = sample.sessions[0]!;
    expect(attentionOf({ ...base, phase: "asking" })).toBe("needs_you");
    expect(attentionOf({ ...base, phase: "failed" })).toBe("error");
    expect(attentionOf({ ...base, phase: "running" })).toBe("working");
    expect(attentionOf({ ...base, phase: "stopped", since: "2026-12-05T10:00:00Z", seen_at: "2026-12-05T09:00:00Z" })).toBe("done");
    expect(attentionOf({ ...base, phase: "stopped", since: "2026-12-05T10:00:00Z", seen_at: "2026-12-05T10:05:00Z" })).toBe("idle");
  });

  test("project groups follow the device list, then branches and sessions follow opening order", () => {
    expect(groupKeys(sample)).toEqual(["mbp/lantern", "mbp/harbor", "mbp/notes", "mini/harbor", "build-01/fieldnotes", "studio/tidepool", "win-pc/beacon"]);
    const tide = buildTree(sample).groups.find((g) => g.key === "studio/tidepool")!;
    expect(tide.branches.map((b) => b.worktree.branch)).toEqual(["main", "perf/virtual-list", "fix/a11y-labels"]);
    expect(tide.branches[1]!.sessions.map((s) => s.session.id)).toEqual(["s09", "s08"]);
  });

  test("a session that starts needing you keeps its place, and so do its branch and group", () => {
    const next = setPhase(sample, "s04", "asking");
    expect(groupKeys(next)).toEqual(groupKeys(sample));
    expect(sessionIds(next)).toEqual(sessionIds(sample));
    const branch = buildTree(next)
      .groups.find((g) => g.key === "mini/harbor")!
      .branches.find((b) => b.worktree.branch === "feat/export-csv");
    expect(branch?.lead?.attention).toBe("needs_you");
  });

  test("a terminal cannot lead its checkout or be the first session opened", () => {
    const snap = setPhase(sample, "s13", "asking");
    const branch = buildTree(snap)
      .groups.find((g) => g.key === "build-01/fieldnotes")!
      .branches.find((b) => b.worktree.branch === "docs/getting-started");
    expect(branch?.lead).toBeNull();
    expect(mostUrgent({ ...snap, sessions: [branch!.sessions[0]!.session] })).toBeNull();
  });

  test("a new session goes to the end of its branch; nothing else moves", () => {
    const next = createSession(sample, { id: "n1", machine: "studio", repo: "tidepool", branch: "perf/virtual-list", agent: "claude", title: "x" });
    expect(groupKeys(next)).toEqual(groupKeys(sample));
    const perf = buildTree(next).groups.find((g) => g.key === "studio/tidepool")!.branches[1]!;
    expect(perf.sessions.map((s) => s.session.id)).toEqual(["s09", "s08", "n1"]);
  });

  test("a collapsed branch shows its most urgent session (waiting on you beats working); the detail opens the most urgent of all", () => {
    const main = buildTree(sample)
      .groups.find((g) => g.key === "mini/harbor")!
      .branches.find((b) => b.worktree.branch === "main");
    expect(main?.lead?.session.id).toBe("s15");
    expect(mostUrgent(sample)?.id).toBe("s10");
  });

  test("done, not viewed turns idle once seen", () => {
    const tree = (snap: Snapshot) => buildTree(snap).groups.flatMap((g) => g.branches.flatMap((b) => b.sessions));
    expect(tree(sample).find((s) => s.session.id === "s04")?.attention).toBe("done");
    expect(tree(markSeen(sample, "s04")).find((s) => s.session.id === "s04")?.attention).toBe("idle");
  });

  test("a closed terminal stays in the archive", () => {
    const closed = closeSession(sample, "s02");
    expect(closed.archived[0]!.id).toBe("s02");
    expect(sessionIds(closed)).not.toContain("s02");
    expect(restoreNeeds(closed, "s02")).toBeNull();
    expect(restoreSession(closed, "s02")).toBe(closed);
  });

  test("closing a shared terminal archives both sessions and only the agent can resume", () => {
    const closed = closeSession(sample, "s03");
    expect(
      closed.archived
        .slice(0, 2)
        .map((s) => s.id)
        .sort(),
    ).toEqual(["s03", "s17"]);
    const resumed = restoreSession(closed, "s03");
    expect(sessionIds(resumed)).toContain("s03");
    expect(sessionIds(resumed)).not.toContain("s17");
    expect(resumed.sessions.find((s) => s.id === "s03")?.shell_session).toBeUndefined();
  });

  test("only occupied branches appear, without unregistering a checkout on close", () => {
    const branches = (snap: Snapshot) =>
      buildTree(snap)
        .groups.find((g) => g.key === "mini/harbor")!
        .branches.map((b) => b.worktree.branch);
    expect(branches(sample)).toEqual(["main", "feat/export-csv", "fix/retry-backoff"]);
    const closed = closeSession(sample, "s04");
    expect(branches(closed)).toEqual(["main", "fix/retry-backoff"]);
    expect(closed.worktrees).toEqual(sample.worktrees);
    expect(closed.archived.some((s) => s.id === "s04")).toBe(true);
    expect(branches(restoreSession(closed, "s04"))).toContain("feat/export-csv");
  });
});

describe("format", () => {
  const now = "2026-12-05T10:30:00Z";
  test("card dates include the clock and compare years in the snapshot time zone", () => {
    const boundary = "2026-12-31T16:01:00Z";
    expect(dateTime(boundary, now, "zh", "Asia/Shanghai")).toBe("2027年1月1日 00:01");
    expect(dateTime(boundary, now, "zh", "UTC")).toBe("12月31日 16:01");
    expect(dateTime("2026-01-01T00:01:00Z", now, "en", "America/Los_Angeles")).toBe("Dec 31, 2025 16:01");
    expect(dateTime("2027-01-01T10:01:00Z", boundary, "en", "Asia/Shanghai")).toBe("Jan 1 18:01");
  });

  test("relative times and run timer", () => {
    const t = makeT(zh);
    expect(relativeTime("2026-12-05T10:29:40Z", now, "zh", t, "UTC")).toBe("刚刚");
    expect(relativeTime("2026-12-05T10:21:00Z", now, "zh", t, "UTC")).toBe("9 分钟前");
    expect(relativeTime("2026-12-05T08:05:00Z", now, "zh", t, "UTC")).toBe("08:05");
    expect(relativeTime("2026-12-04T16:40:00Z", now, "zh", t, "UTC")).toBe("昨天");
    expect(relativeTime("2026-11-20T16:40:00Z", now, "en", makeT(en), "UTC")).toBe("Nov 20");
    expect(runTimer("2026-12-05T10:29:17Z", now)).toBe("0:43");
    expect(runTimer("2026-12-05T09:27:44Z", now)).toBe("1:02:16");
  });

  test("an error code reads as its sentence; one with none as “Couldn't + action” for the place, never the code", () => {
    const t = makeT(zh);
    expect(errorSentence(t, "agent_exited", "errors.cannotContinue", { agent: "Codex" })).toBe("无法继续：Codex 意外退出");
    expect(errorSentence(t, "no_such_code", "errors.cannotContinue")).toBe("无法继续");
    expect(errorSentence(t, "no_such_code", "errors.cannotSend")).toBe("无法发送");
    expect(errorSentence(makeT(en), "no_such_code", "errors.cannotSend")).toBe("Couldn't send");
  });

  test("a sentence splits around its slot, keeping the spacing the slot gets", () => {
    expect(aroundSlot(makeT(zh), "newSession.ask", "project", "harbor")).toEqual(["我们应该在 ", "harbor", " 中做些什么？"]);
    expect(aroundSlot(makeT(zh), "newSession.ask", "project", "工坊")).toEqual(["我们应该在", "工坊", "中做些什么？"]);
    expect(aroundSlot(makeT(en), "newSession.ask", "project", "do")).toEqual(["What should we do in ", "do", "?"]);
    expect(aroundSlot(makeT(en), "newSession.askTerminal", "project", "harbor")).toEqual(["What should we run in ", "harbor", "?"]);
  });
});

describe("fixtures", () => {
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
  const files = ["sample", "sample.en", "worst", "worst.en", "empty", "empty.en"];
  test.each(files)("%s: well-formed times, known machines and worktrees", async (name) => {
    const snap = (await import(`../../design/fixtures/${name}.json`)).default as Snapshot;
    const machines = new Set(snap.machines.map((m) => m.id));
    const domains = new Set(snap.domains.map((d) => d.id));
    expect(snap.now).toMatch(ISO);
    for (const m of snap.machines) expect(domains.has(m.domain)).toBe(true);
    for (const w of snap.worktrees) expect(machines.has(w.machine)).toBe(true);
    for (const s of [...snap.sessions, ...snap.archived]) {
      expect(machines.has(s.machine)).toBe(true);
      for (const t of [s.since, s.seen_at, s.closed_at]) if (t !== undefined) expect(t).toMatch(ISO);
    }
    // Archived sessions may have lost their worktree (restoring checks it out again, or asks where).
    for (const s of snap.sessions) expect(snap.worktrees.some((w) => w.machine === s.machine && w.repo === s.repo && w.branch === s.branch)).toBe(true);
  });
});

describe("short time", () => {
  test("now, minutes, hours, days, then the date", async () => {
    const { shortTime } = await import("../../design/strings/format.js");
    const now = "2026-12-05T10:30:00Z";
    const t = makeT(zh);
    expect(shortTime("2026-12-05T10:29:40Z", now, "zh", t, "UTC")).toBe("刚刚");
    expect(shortTime("2026-12-05T10:21:00Z", now, "zh", t, "UTC")).toBe("9分");
    expect(shortTime("2026-12-05T08:05:00Z", now, "en", makeT(en), "UTC")).toBe("2h");
    expect(shortTime("2026-12-03T08:05:00Z", now, "zh", t, "UTC")).toBe("2天");
    expect(shortTime("2026-11-20T16:40:00Z", now, "zh", t, "UTC")).toBe("11/20");
    expect(shortTime("2026-11-20T16:40:00Z", now, "en", makeT(en), "UTC")).toBe("Nov 20");
  });
});

describe("connection and restore", () => {
  test("hub first, then the machine", () => {
    expect(connectionOf(sample, "build-02")).toBe("offline");
    expect(connectionOf(sample, "mini")).toBe("online");
    expect(connectionOf(withConnection(sample, "machine", "mini"), "mini")).toBe("offline");
    const hubDown = withConnection(sample, "hub", "mini");
    expect(connectionOf(hubDown, "mini")).toBe("unreachable");
    expect(connectionOf(hubDown, "mbp")).toBe("unreachable");
    expect(connectionOf(hubDown, "studio")).toBe("online");
  });

  test("out of reach: state unknown, no urgency, branches stay as they were", () => {
    const down = withConnection(sample, "machine", "mini");
    const nodes = buildTree(down).groups.flatMap((g) => g.branches.flatMap((b) => b.sessions));
    const s01 = nodes.find((n) => n.session.id === "s01");
    expect(s01?.offline).toBe(true);
    expect(s01?.attention).toBe("idle");
    expect(nodes.find((n) => n.session.id === "s10")?.offline).toBeUndefined();
    // What opens first skips the machine nobody can reach.
    expect(mostUrgent(down)?.machine).not.toBe("mini");
  });

  test("restoring: ready, a fresh checkout, or the user picks a place", () => {
    expect(restoreNeeds(sample, "a01")).toBe("ready");
    expect(restoreNeeds(sample, "a02")).toBe("checkout");
    expect(restoreNeeds(sample, "a05")).toBe("location");
    const checkedOut = restoreSession(sample, "a02");
    expect(checkedOut.worktrees.some((w) => w.machine === "studio" && w.branch === "chore/css-vars")).toBe(true);
    // The branch is gone: nothing happens until a place is chosen.
    expect(restoreSession(sample, "a05")).toBe(sample);
    const onMain = restoreSession(sample, "a05", { branch: "main" });
    expect(onMain.sessions.find((s) => s.id === "a05")?.branch).toBe("main");
    expect(onMain.worktrees.filter((w) => w.machine === "mbp" && w.repo === "lantern" && w.branch === "main")).toHaveLength(1);
  });
});
