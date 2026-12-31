import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { runDetached } from "../../shared/detached";
import { App } from "./App";
import { initBackground } from "./background/sample";
import { clearDomainAttachments } from "./data/attachments-web";
import { dropDomainLogo } from "./data/domain-logos";
import { useHostsState } from "./data/hosts";
import { clearDomainInterrupts } from "./data/interrupts";
import { useListsState } from "./data/lists-state";
import { live, presence } from "./data/live";
import { openNotice } from "./data/notice-open";
import { useOpsState } from "./data/ops-state";
import { clearDomainOutgoing } from "./data/outbox";
import { followPanes } from "./data/page";
import { clearDomainPeers } from "./data/peers";
import { usePresence, watchedSessions } from "./data/presence";
import { showLive } from "./data/screens";
import { useNotifyPrefsState } from "./data/settings-web";
import { clearDomainTopics } from "./data/topic-members";
import { scoped } from "./data/view";
import { dropDrafts } from "./detail/drafts";
import { useExtras } from "./detail/extras";
import { dropReadingPlaces } from "./detail/reading";
import { dismissEvent } from "./events/panel";
import { openLink } from "./files/links";
import { changedOnDisk, useFiles } from "./files/store";
import { openDecision, useInbox } from "./inbox/store";
import { navigation } from "./navigation";
import { currentPlatform, inElectron } from "./platform";
import { previewUpdate } from "./platform/browser";
import { useStore } from "./store";
import { taskActions } from "./tasks/actions";
import { openTask, startTask, useTasks } from "./tasks/store";
import { dropDomainWritten } from "./tasks/written";
import { useNotice } from "./ui/SystemNotice";
import { installSpinSync } from "./ui/spinSync";
// Geist (Latin and figures) and Geist Mono ship with the app; Chinese falls back to the system's PingFang SC.
import "@fontsource-variable/geist";
import "./styles/mono.css";
import "@fontsource-variable/jetbrains-mono";
import "./styles/app.css";
import "./styles/page.css";
import "./styles/inbox.css";
import "./styles/tasks.css";

// Hooks for design/checks (browser only): read the state, fire simulated hub events.
if (!inElectron) {
  Object.assign(window, {
    coveDebug: {
      background: initBackground(new URLSearchParams(location.search)),
      state: () => useStore.getState(),
      navigation,
      simulate: (id: string, phase: "asking" | "failed" | "running" | "stopped") => useStore.getState().simulate(id, phase),
      log: () => useStore.getState().log,
      // Simulate a request already submitted, before the client learned the new command list.
      submit: (id: string, text: string) => {
        const session = useStore.getState().snap.sessions.find((x) => x.id === id);
        if (session) useExtras.getState().send(session, text, []);
      },
      tasks: () => ({ ...useTasks.getState(), openTask, startTask, remove: taskActions.remove }),
      notify: (id: string) => useNotice.getState().show(id),
      // An interrupt pressed on a session (flows §4), and the sample hub's answer to it (events.md E5).
      interrupt: (id: string) => {
        const session = useStore.getState().snap.sessions.find((x) => x.id === id);
        if (session) useExtras.getState().interrupt(session);
      },
      settleInterrupt: (id: string, result: "interrupted" | "unknown") => useExtras.getState().settleInterrupt(id, result),
      files: () => useFiles.getState(),
      // A file link followed in a session, as a reply's or a tool row's (files.md §6).
      openLink: (id: string, link: string) => openLink(id, link),
      // A file changed on its device by something else (the agent): files.md §2“Changed on disk”.
      changeOnDisk: (machine: string, path: string, text: string[]) => changedOnDisk(machine, path, text),
      update: previewUpdate,
    },
  });
}

// The App: the stores follow the hub data, which starts from the main process's list of domains.
if (live) {
  live.onDropped((hubId) => {
    dropDrafts(hubId);
    dropDomainWritten(hubId);
    dropReadingPlaces(hubId);
    useOpsState.getState().clearDomain(hubId);
    useListsState.getState().clearDomain(hubId);
    useHostsState.getState().clearDomain(hubId);
    useNotifyPrefsState.getState().clearDomain(hubId);
    clearDomainAttachments(hubId);
    dropDomainLogo(hubId);
    clearDomainOutgoing(hubId);
    clearDomainInterrupts(hubId);
    clearDomainPeers(hubId);
    clearDomainTopics(hubId);
  });
  showLive(live);
  followPanes();
  // A system notification clicked (components §13): its session opens, in its domain. Listened for before the
  // first render, because the click that opened the window is handed over as soon as the page has loaded.
  currentPlatform().onOpenNotice((target) => {
    if (!target.approval && !target.inbox) return target.task === undefined ? openNotice(target) : openTask(scoped(target.hub_id, target.task));
    const store = useStore.getState();
    store.setModule("inbox");
    store.closeBeside();
    useInbox.setState({ tab: "todo", type: null });
    dismissEvent();
    if (target.inbox) store.setScope(target.hub_id);
    openDecision(target.approval ? scoped(target.hub_id, target.approval) : undefined);
  });
  // Where the person is (data/presence.ts): the window's focus here, the computer's input from the main process.
  window.addEventListener("focus", () => usePresence.setState({ focused: true }));
  window.addEventListener("blur", () => usePresence.setState({ focused: false }));
  usePresence.setState({ focused: document.hasFocus() });
  let looked: string | undefined;
  const look = () => {
    const now = watchedSessions(useStore.getState(), usePresence.getState());
    if (now.join() === looked) return;
    looked = now.join();
    presence?.view(now);
  };
  useStore.subscribe(look);
  usePresence.subscribe(look);
  look();
  runDetached("hub.refresh", live.refresh());
}

installSpinSync();

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
