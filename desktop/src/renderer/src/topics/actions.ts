// What moves the topics page (topics §3): a topic, the relation graph, and the session next to either. Making and
// changing topics is edit.ts.

import { openingBeside, openingTopic } from "../opening";
import { currentPane, drawerKey, pagePanes, placeFrom, topicPanes } from "../panes";
import { recorder } from "../record";
import { uncalled } from "../room";
import { machineOf } from "../scenarios";
import { hasChat, topicOf, topicOfSession } from "../shared";
import { type Actions, type Face, GRAPH, type Store } from "../state";

type TopicActions = Pick<Actions, "openTopic" | "openGraph" | "openBeside" | "closeBeside" | "openCalled" | "openFrom" | "replaceMain" | "startTopic" | "focusPane" | "setBesideWidth" | "renameTopic">;

/** How many times a page that starts a main session was opened: each opening starts it over. */
let seq = 0;

export function topicActions(set: (change: Partial<Store> | ((s: Store) => Partial<Store>)) => void, get: () => Store): TopicActions {
  const record = recorder(set);
  const opened = (id: string, face: Face) => record({ action: "open", session: id, machine: machineOf(get().snap, id), face });
  /** A terminal has the one face. */
  const faceOf = (id: string, face: Face): Face => {
    const session = get().snap.sessions.find((x) => x.id === id);
    return session && !hasChat(session.agent) ? "terminal" : face;
  };
  return {
    openTopic: (id, beside, face = "chat") => {
      const turned = openingTopic(get(), id, beside, beside === undefined ? face : faceOf(beside, face));
      if (!turned) return;
      set(turned);
      const { main, beside: next } = topicPanes(get());
      if (main) opened(main.id, main.face);
      if (next) opened(next.id, next.face);
    },
    openGraph: () =>
      set((s) => ({ module: "topics", topicPage: { kind: "graph" }, topicViews: { ...s.topicViews, [GRAPH]: { face: "chat", beside: null } }, page: "detail", ...uncalled(s), railOpen: false })),
    openBeside: (id, face = "chat") => {
      const up = faceOf(id, face);
      const next = openingBeside(get(), id, up);
      if (!next) return;
      set(next);
      opened(id, up);
    },
    closeBeside: () =>
      set((s) => {
        const key = drawerKey(s);
        return key === undefined ? {} : { topicViews: { ...s.topicViews, [key]: { face: pagePanes(s).main?.face ?? "chat", beside: null } }, besideFocus: false, sidebarCalled: false };
      }),
    openCalled: (id, face = "chat") => {
      const s = get();
      const topic = topicOfSession(s.snap, id);
      if (topic) s.openTopic(topic.id, id, face);
      else s.openSession(id, face);
    },
    openFrom: (id, face = "chat") => {
      const s = get();
      const place = placeFrom(s, id);
      if (place === "main" || place === "beside") s.focusPane(place === "beside");
      else if (place === "next") s.openBeside(id, face);
      else if (place === "called") s.openCalled(id, face);
      else s.openSession(id, face);
    },
    replaceMain: (id) => {
      if (!topicOf(get().snap, id)) return;
      seq += 1;
      set((s) => ({ module: "topics", topicPage: { kind: "replace", id, seq }, page: "detail", ...uncalled(s), railOpen: false }));
    },
    startTopic: () => {
      seq += 1;
      set((s) => ({ module: "topics", topicPage: { kind: "new", last: currentPane(s)?.id ?? null, seq }, page: "detail", ...uncalled(s), railOpen: false }));
    },
    focusPane: (besideFocus) => set((s) => (s.besideFocus === besideFocus ? {} : { besideFocus })),
    setBesideWidth: (besideWidth) => set({ besideWidth }),
    renameTopic: (renamingTopic) => set({ renamingTopic }),
  };
}
