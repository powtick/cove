// The renderer's topic operations and projected lists against the mock hub, including the actual wire parameters.
import { expect, test } from "bun:test";
import { SHARED_CONSTANTS, type SharedConstants } from "@cove/backend/ops";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import type { Topic, TopicRepo } from "../../design/fixtures/topics.js";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { call } from "../src/renderer/src/data/cove";
import { addRepoOp, createSessionOp } from "../src/renderer/src/data/create-ops";
import { startHubData } from "../src/renderer/src/data/hub";
import { Launches } from "../src/renderer/src/data/launch";
import { operationError } from "../src/renderer/src/data/messages";
import { locationOf, sessionFiles } from "../src/renderer/src/data/session-file";
import { dissolveTopicOp, makeTopicOp, renameTopicOp, replayRepos, saveReposOp } from "../src/renderer/src/data/topic-ops";
import { scoped, snapshotOf, unscoped } from "../src/renderer/src/data/view";
import { diskOf, FILES, makeT, STRINGS, workingText } from "../src/renderer/src/shared";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const { deviceMiniId: MINI, deviceMbpId: MBP } = MOCK_DEFAULTS;
const HARBOR = "0190a8f0-0000-7000-8000-000000000100";
const HERE = { hubId: HUB_ID, device: MINI, agent: "claude-code", place: null };
const repos = [{ device: MINI, workspace: HARBOR }];

async function setup(scenarios: ConstructorParameters<typeof MockWire>[0] = ["topics"]) {
  const wire = new MockWire(scenarios);
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await wire.settle();
    const out = await settled;
    if (!out.ok) throw out.error;
    return out.value;
  };
  const snap = () => snapshotOf(runtime.store.getState(), "2026-12-11T12:00:00.000Z", "UTC");
  const topic = (id = scoped(HUB_ID, MOCK_DEFAULTS.topicId)) => {
    const t = snap().topics?.find((t) => t.id === id);
    if (!t) throw new Error("missing topic");
    return t;
  };
  const inputs = (method: string) => wire.requests.filter((r) => r.method === "_cove/" + method).map((r) => r.params);
  function setLimits(limits: Pick<SharedConstants, "topic_repos_max" | "topic_repo_note_max_chars">) {
    const entry = runtime.store.getState().domains[HUB_ID];
    if (!entry?.hello) throw new Error("missing hello");
    const constants = { ...entry.hello.constants, ...limits };
    runtime.store.setState({ domains: { [HUB_ID]: { ...entry, hello: { ...entry.hello, constants } } } });
  }
  return { wire, runtime, run, snap, topic, inputs, setLimits };
}

function replacing(topic: Topic) {
  return { ...HERE, device: MBP, topic: { id: unscoped(topic.id)?.id ?? "", replaces: unscoped(topic.main)?.id ?? "" } };
}

test("an empty hub advertises repository support before its first topic", async () => {
  const h = await setup([]);
  expect(h.snap().topics).toEqual([]);
  expect(h.snap().domains[0]?.topicRepos).toEqual({ max: SHARED_CONSTANTS.topic_repos_max, noteMax: SHARED_CONSTANTS.topic_repo_note_max_chars });
  const legacy = await setup(["topic-legacy"]);
  expect(legacy.snap().topics).toEqual([]);
  expect(legacy.snap().domains[0]?.topicRepos).toBeUndefined();
});

test("the domain uses the repository and note limits from its own hello", async () => {
  const h = await setup();
  h.setLimits({ topic_repos_max: 2, topic_repo_note_max_chars: 3 });
  expect(h.snap().domains[0]?.topicRepos).toEqual({ max: 2, noteMax: 3 });
  h.setLimits({ topic_repo_note_max_chars: undefined });
  expect(h.snap().domains[0]?.topicRepos).toEqual({ max: 2, noteMax: SHARED_CONSTANTS.topic_repo_note_max_chars });
});

test("a hello without the limit overrides cached topic homes and lists", async () => {
  const h = await setup();
  const key = h.topic().home?.files;
  if (!key) throw new Error("missing home");
  h.setLimits({ topic_repos_max: undefined });
  expect(h.snap().domains[0]?.topicRepos).toBeUndefined();
  expect(h.topic().home).toBeUndefined();
  expect(h.topic().repos).toBeUndefined();
  expect(locationOf(h.runtime, key)).toBeUndefined();
});

test("a topic starts in its own workspace, hidden from projects and checkouts, named after the topic even after rename", async () => {
  const h = await setup();
  const { projects, worktrees } = h.snap();
  const result = await h.run(createSessionOp(h.runtime, { ...HERE, topic: { name: "Billing", repos } }));
  if (!result.ok || !result.topic) throw new Error(JSON.stringify(result));
  expect(h.inputs("topic/start")[0]).toMatchObject({ device: MINI, topic_name: "Billing", repos });
  expect(h.inputs("topic/start")[0]).not.toHaveProperty("place");
  const topic = h.topic(result.topic);
  expect(topic.home).toMatchObject({ device: scoped(HUB_ID, MINI), ready: true });
  expect(topic.repos?.[0]).toMatchObject({ device: scoped(HUB_ID, MINI), name: "harbor", workspace: HARBOR });
  expect(h.snap().projects).toEqual(projects);
  expect(h.snap().worktrees).toEqual(worktrees);
  const main = () => h.snap().sessions.find((s) => s.id === topic.main);
  expect(main()).toMatchObject({ repo: "Billing", branch: "", home_topic: topic.id });
  await h.run(renameTopicOp(h.runtime, topic.id, "Payments", topic.version));
  expect(main()?.repo).toBe("Payments");
  await h.run(dissolveTopicOp(h.runtime, topic.id, false));
  expect(main()).toMatchObject({ repo: "Payments", branch: "", home_topic: topic.id });
  expect(h.snap().projects).toEqual(projects);
  expect(locationOf(h.runtime, result.scopedId)?.root).toBe(topic.home?.path);
  expect(locationOf(h.runtime, topic.home?.files ?? "")).toBeUndefined();
});

test("an existing main keeps its own location while its home becomes available and opens through a separate file target", async () => {
  const h = await setup(["topic-home-later"]);
  const main = h.snap().sessions.find((s) => s.machine === scoped(HUB_ID, MINI));
  if (!main) throw new Error("missing session");
  const before = locationOf(h.runtime, main.id);
  const id = await h.run(makeTopicOp(h.runtime, main.id, "Existing", repos));
  expect(h.inputs("topic/create")[0]).toMatchObject({ session: unscoped(main.id)?.id, name: "Existing", repos });
  expect(h.topic(id).home?.ready).toBe(false);
  h.wire.hub.setScenario("topic-home-ready");
  await h.wire.settle();
  const home = h.topic(id).home;
  if (!home?.ready || !home.files || !home.path) throw new Error("missing home");
  expect(locationOf(h.runtime, main.id)?.root).toBe(before?.root);
  const ops = sessionFiles(h.runtime, home.files, { next: () => crypto.randomUUID() });
  const path = home.path + "/progress.md";
  expect((await h.run(ops.list(home.path))).map((e) => e.path)).toContain(path);
  const progress = (await h.run(ops.read(path))).page?.text;
  expect(progress).toBeDefined();
  expect(diskOf(FILES, h.snap(), home.device).files[path]?.text?.join("\n")).toBe(progress);
  expect(h.inputs("fs/read").at(-1)).toMatchObject({ session: unscoped(home.files)?.id, path });
});

test("a stale list edit replays only the changed rows against the conflict response", async () => {
  const h = await setup();
  const row = (device: string, name: string): TopicRepo => {
    const machine = scoped(HUB_ID, device);
    const p = h.snap().projects?.find((p) => p.machine === machine && p.name === name);
    if (!p?.id) throw new Error("missing project");
    return { device: machine, device_name: device, workspace: p.id, path: p.path, name, removed: false };
  };
  const a = row(MINI, "harbor");
  const b = row(MBP, "lantern");
  await h.run(saveReposOp(h.runtime, h.topic(), [a]));
  const base = h.topic();
  await h.run(saveReposOp(h.runtime, base, [a, { ...b, note: "theirs" }]));
  await h.run(saveReposOp(h.runtime, base, [{ ...a, note: " mine " }]));
  const sent = h.inputs("topic/repos");
  expect(sent).toHaveLength(4);
  expect(sent.at(-1)).toEqual({
    topic: MOCK_DEFAULTS.topicId,
    version: base.version + 1,
    repos: [
      { device: MINI, workspace: HARBOR, note: "mine" },
      { device: MBP, workspace: b.workspace, note: "theirs" },
    ],
  });
  expect(h.topic().repos?.map((r) => r.note)).toEqual(["mine", "theirs"]);
  expect(replayRepos([a, b], [b], [a, { ...b, note: "updated" }])).toEqual([{ ...b, note: "updated" }]);
  expect(replayRepos([a], [{ ...a, note: "mine" }, b], [])).toEqual([b]);
});

test("a home returned by an import cannot be registered as a project", async () => {
  const h = await setup();
  const home = h.topic().home;
  if (!home?.path) throw new Error("missing home");
  const device = unscoped(home.device)?.id ?? "";
  await expect(h.run(addRepoOp(h.runtime, HUB_ID, device, home.path))).rejects.toMatchObject({ name: "topic_home_import" });
  expect(operationError(makeT(STRINGS.zh), "topic_home_import")).toBe("不能把主仓库导入为项目");
  expect(h.snap().projects?.some((p) => p.path === home.path)).toBe(false);
});

test("removing a project leaves its name, path and note in the list until explicitly removed", async () => {
  const h = await setup();
  const project = await h.run(addRepoOp(h.runtime, HUB_ID, MINI, "/home/dev/notes"));
  const entry = { device: scoped(HUB_ID, MINI), workspace: project.id, note: "keep", name: project.name, path: project.path, device_name: "Mac mini", removed: false };
  await h.run(saveReposOp(h.runtime, h.topic(), [entry]));
  const link = h.runtime.link(HUB_ID);
  if (!link) throw new Error("missing link");
  await h.run(call(link, "repo/remove", { workspace: project.id }));
  expect(h.topic().repos).toEqual([{ ...entry, removed: true }]);
  await h.run(saveReposOp(h.runtime, h.topic(), []));
  expect(h.topic().repos).toEqual([]);
});

test("a cross-device replacement reports copy progress and turns off the old file target", async () => {
  const h = await setup();
  const result = await h.run(createSessionOp(h.runtime, { ...HERE, topic: { name: "Move", repos: [] } }));
  if (!result.ok || !result.topic) throw new Error(JSON.stringify(result));
  const topic = h.topic(result.topic);
  const old = topic.home?.files;
  if (!old) throw new Error("missing file target");
  const seen: string[] = [];
  const stop = h.runtime.link(HUB_ID)?.launches.store.subscribe(({ requests }) => {
    for (const step of requests.values()) if (step.kind === "copying_home" && step.object) seen.push(step.object);
  });
  const moved = await h.run(createSessionOp(h.runtime, replacing(topic)));
  stop?.();
  expect(moved).toMatchObject({ ok: true });
  expect(seen).toHaveLength(2);
  expect(seen[0]).toMatch(/^[1-9][0-9]?%$/);
  expect(seen[1]).toBe("100%");
  expect(h.inputs("topic/replace")[0]).not.toHaveProperty("place");
  expect(h.topic(topic.id).home?.device).toBe(scoped(HUB_ID, MBP));
  expect(locationOf(h.runtime, old)).toBeUndefined();
});

test("copy with an unknown total displays bytes, then a percentage on the same clock", async () => {
  const launches = new Launches();
  const id = "progress";
  const run = launches.run(id, undefined, async () => {
    for (const copy of [{ bytes: 0 }, { bytes: 0, total_bytes: 0 }, { bytes: 0, total_bytes: 4000 }]) {
      launches.progress({ request_id: id, stage: "creating_session", copy }, 0);
      expect(workingText(makeT(STRINGS.zh), launches.store.getState().requests.get(id)!)).toBe("正在复制主仓库");
    }
    launches.progress({ request_id: id, stage: "creating_session", copy: { bytes: 1536 } }, 0);
    const start = launches.store.getState().requests.get(id);
    if (!start) throw new Error("missing step");
    expect(workingText(makeT(STRINGS.zh), start)).toBe("正在复制主仓库 · 1.5 KB");
    launches.progress({ request_id: id, stage: "creating_session", copy: { bytes: 3000, total_bytes: 4000 } }, 1000);
    expect(launches.store.getState().requests.get(id)).toEqual({ ...start, object: "75%" });
    throw new Error("interrupted");
  });
  await expect(run).rejects.toThrow("interrupted");
  expect(launches.store.getState().requests.size).toBe(0);
});

test("home errors show translated causes and keep unknown codes off screen", () => {
  const text = (reason: string, lang: "en" | "zh") => operationError(makeT(STRINGS[lang]), { key: "topics.homeFailed", reason });
  expect(text("ENOSPC", "zh")).toBe("主仓库没有准备好：硬盘空间不足");
  expect(text("interrupt_failed", "en")).toBe("Couldn’t prepare the main repository: the previous main session is still running");
  expect(text("unknown_reason", "zh")).toBe("主仓库没有准备好");
  expect(text("constructor", "en")).toBe("Couldn’t prepare the main repository");
  for (const reason of ["EACCES", "EEXIST", "git_init", "invalid_reply", "ENOENT", "EDQUOT", "source_changed", "verification_failed", "register_failed", "still_running", "unsupported_entry", "EIO"]) {
    expect(text(reason, "zh")).toContain("：");
    expect(text(reason, "en")).not.toContain(reason);
  }
});

test("a failed copy or a node without home support keeps the original topic intact", async () => {
  const h = await setup();
  const result = await h.run(createSessionOp(h.runtime, { ...HERE, topic: { name: "Stay", repos: [] } }));
  if (!result.ok || !result.topic) throw new Error(JSON.stringify(result));
  const base = h.topic(result.topic);
  h.wire.hub.setScenario("topic-copy-failed");
  const moved = await h.run(createSessionOp(h.runtime, replacing(base)));
  expect(moved).toMatchObject({ ok: false, error: { name: "topic_home_failed", data: { device: MBP, reason: "ENOSPC" } } });
  expect(h.topic(base.id)).toEqual(base);
  h.wire.hub.setScenario("topic-node-old");
  const blocked = await h.run(createSessionOp(h.runtime, replacing(base)));
  expect(blocked).toMatchObject({ ok: false, error: { name: "capability_missing", data: { device: MBP } } });
  expect(h.topic(base.id)).toEqual(base);
});

test("a hub without topic homes still accepts a topic at a selected place", async () => {
  const h = await setup(["topics", "topic-legacy"]);
  expect(h.snap().domains[0]?.topicRepos).toBeUndefined();
  expect(h.topic().home).toBeUndefined();
  expect(h.topic().repos).toBeUndefined();
  const place = { workspace: HARBOR };
  const result = await h.run(createSessionOp(h.runtime, { ...HERE, place, topic: { name: "Legacy" } }));
  expect(result.ok).toBe(true);
  expect(h.inputs("topic/start")[0]).toMatchObject({ place });
  expect(h.inputs("topic/start")[0]).not.toHaveProperty("repos");
  const topic = h.topic();
  const swap = await h.run(createSessionOp(h.runtime, { ...replacing(topic), device: MINI, place }));
  expect(swap.ok).toBe(true);
  expect(h.inputs("topic/replace")).toHaveLength(1);
  expect(h.inputs("topic/replace")[0]).toMatchObject({ place });
  expect(h.inputs("topic/replace")[0]).not.toHaveProperty("repos");
});
