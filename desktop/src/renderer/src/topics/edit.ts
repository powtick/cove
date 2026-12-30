// Making and changing topics (topics §4 and §5): the dialog's state and the starting page's name, and one request per change, to the topic's own domain.
// The browser preview does it to its samples.

import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { recordWriteFailure } from "../data/actions";
import { live } from "../data/live";
import { TOPICS_OPS, useOpsState } from "../data/ops-state";
import { domainsWith } from "../data/settings-ops";
import { dissolveTopicOp, makeTopicOp, renameTopicOp, repoInputs } from "../data/topic-ops";
import { unscoped } from "../data/view";
import { connectionOf, hasChat, type Session, type Snapshot, type Topic, type TopicRepo, type Translate, topicOf, topicOfSession } from "../shared";
import { recordAction, useStore } from "../store";
import { nameFrom } from "../tasks/outcome";
import { useConfirm } from "../ui/Confirm";
import { dissolveSampleTopic, makeSampleTopic, renameSampleTopic } from "./sample";

interface TopicForm {
  /** The dialog is open; `from`: on this session, whose topic it makes; else to choose between a new one and one that is there. */
  readonly open: boolean;
  readonly from: string | undefined;
}

export const useTopicForm = create<TopicForm>()(() => ({ open: false, from: undefined }));

export const askTopic = () => useTopicForm.setState({ open: true, from: undefined });
export const askMakeTopic = (session: string) => useTopicForm.setState({ open: true, from: session });
export function closeTopicForm(): void {
  useTopicForm.setState({ open: false });
  useOpsState.getState().clearError(FORM_OPS);
}

interface NewTopic {
  /** The name written; empty, the topic takes `first`, the first words of its message. */
  readonly name: string;
  readonly first: string;
  readonly repos: TopicRepo[];
}

/** What the page that starts a topic keeps besides its draft, while the app runs. */
export const useNewTopic = create<NewTopic>()(() => ({ name: "", first: "", repos: [] }));

/** What a topic started with this message is called. */
export const nameOfNew = (t: Translate, text: string): string => useNewTopic.getState().name.trim() || nameFrom(text) || t("tasks.untitled");

/** What went wrong making a topic shows in the dialog. */
export const FORM_OPS = "topic-form";

/** Whether the domain of a device has topics: an older hub, or one with the module off, has none. */
export function topicsOn(snap: Snapshot, machine: string): boolean {
  const domain = snap.machines.find((m) => m.id === machine)?.domain;
  return !live || (domain !== undefined && domainsWith(live.store.getState(), "topics").includes(domain));
}

/** A conversation in no topic, where there are topics. */
export const canMakeTopic = (snap: Snapshot, session: Session): boolean => hasChat(session.agent) && topicOfSession(snap, session.id) === undefined && topicsOn(snap, session.machine);

/** Sends one change; a failure says so on the topics page, or in the dialog. */
async function send(key: string, op: string, change: () => Promise<void>, at = TOPICS_OPS): Promise<boolean> {
  useOpsState.getState().clearError(at);
  try {
    await change();
    return true;
  } catch (error) {
    recordWriteFailure(at, { hubId: unscoped(key)?.hub ?? "", op: `_cove/${op}`, error });
    return false;
  }
}

/** Makes a topic of a session that is there, and opens it. Resolves false when the hub refused. */
export async function makeTopic(session: string, name: string, repos?: TopicRepo[]): Promise<boolean> {
  const inputs = repos && repoInputs(repos);
  recordAction({ action: "topic/create", session, name, ...(inputs && { repos: inputs }) });
  if (!live) {
    useStore.getState().openTopic(makeSampleTopic(session, name, repos));
    return true;
  }
  const runtime = live;
  return send(
    session,
    "topic/create",
    async () => {
      const topic = await makeTopicOp(runtime, session, name, inputs);
      useOpsState.getState().expectOpen(session, "chat", topic);
    },
    FORM_OPS,
  );
}

export function renameTopic(id: string, name: string): void {
  const topic = topicOf(useStore.getState().snap, id);
  const next = name.trim();
  useStore.getState().renameTopic(null);
  if (!topic || !next || next === topic.name) return;
  recordAction({ action: "topic/rename", topic: id, name: next });
  if (!live) return renameSampleTopic(id, next);
  const runtime = live;
  runDetached(
    "topic.rename",
    send(id, "topic/rename", () => renameTopicOp(runtime, id, next, topic.version)),
  );
}

function dissolve(id: string, closeSessions: boolean): void {
  recordAction({ action: "topic/dissolve", topic: id, close_sessions: closeSessions });
  if (!live) return dissolveSampleTopic(id, closeSessions);
  const runtime = live;
  runDetached(
    "topic.dissolve",
    send(id, "topic/dissolve", () => dissolveTopicOp(runtime, id, closeSessions)),
  );
}

/** Asks before a topic goes: alone, or with its open sessions closed. */
export function askDissolve(t: Translate, topic: Topic): void {
  const { snap } = useStore.getState();
  const open = snap.sessions.filter((s) => s.topic === topic.id);
  const away = open.filter((s) => connectionOf(snap, s.machine) !== "online").length;
  const run = () => dissolve(topic.id, false);
  const title = t("topics.dissolveAsk", { name: topic.name });
  if (open.length === 0) return useConfirm.getState().open({ title, body: t("topics.dissolveOver"), action: t("topics.dissolve"), safe: true, run });
  useConfirm.getState().open({
    title,
    body: away > 0 ? t("topics.dissolveAway", { n: open.length, k: away }) : t("topics.dissolveOpen", { n: open.length }),
    action: t("topics.dissolveOk"),
    safe: true,
    run,
    otherLabel: t("topics.dissolveClose"),
    runOther: () => dissolve(topic.id, true),
  });
}
