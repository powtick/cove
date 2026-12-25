import { activeJump } from "./opening";
import { currentPlatform } from "./platform";
import { usePluginPages } from "./plugins/store";
import type { Jump } from "./state";
import { type Drawer, type Store, useStore } from "./store";

/** A step undone in the current module. The path is discarded on a new destination or domain. */
type Step = { drawer: Drawer } | { task: string } | { jump: Jump } | "settings" | "detail";
const ahead: Step[] = [];
let restoring = false;

function hasSession(s: Store, id: string) {
  return s.snap.sessions.some((x) => x.id === id) || s.snap.archived.some((x) => x.id === id);
}

export function canGoBack(s: Store): boolean {
  if (s.first) return false;
  if (s.module === "devices") return !!s.drawer;
  if (s.module === "tasks") return s.task !== null;
  if (s.module === "plugins") return usePluginPages.getState().page !== null;
  if (s.module === "settings") return s.tier === "narrow" && s.settingsPage === "group";
  if (s.module !== "sessions") return false;
  if (s.tier === "narrow") return s.page === "detail";
  const jump = activeJump(s);
  return !!jump && hasSession(s, jump.from);
}

function forwardStep(s: Store): Step | undefined {
  const step = ahead.at(-1);
  if (s.first || !step) return;
  if (typeof step !== "string" && "jump" in step && !hasSession(s, step.jump.to)) return;
  return step;
}

export function navigation(s = useStore.getState()) {
  return { back: canGoBack(s), forward: !!forwardStep(s) };
}

export function forward(s: Store): boolean {
  const step = forwardStep(s);
  if (!step) return false;
  ahead.pop();
  restoring = true;
  try {
    if (step === "detail") useStore.setState({ page: "detail" });
    else if (step === "settings") s.setSettingsGroup(s.settingsGroup);
    else if ("drawer" in step) s.openDrawer(step.drawer);
    else if ("task" in step) s.openTask(step.task);
    else s.jump(step.jump.to, step.jump.anchor);
  } finally {
    restoring = false;
  }
  return true;
}

/** Also recognize a return via the on-screen button or Esc. Normal sidebar selections never add a step. */
function returned(prev: Store, next: Store): Step | undefined {
  if (prev.module === "devices" && prev.drawer) {
    const d = prev.drawer;
    const parent = next.drawer;
    if (!parent || (d.kind === "card" && d.page && parent.kind === "card" && parent.id === d.id && parent.role === d.role && !parent.page)) return { drawer: d };
  }
  if (prev.module === "tasks" && prev.task !== null && next.task === null) return { task: prev.task };
  if (prev.module === "settings" && prev.tier === "narrow" && prev.settingsPage === "group" && next.settingsPage === "nav") return "settings";
  if (prev.module !== "sessions") return;
  if (prev.tier === "narrow" && prev.page === "detail" && next.page === "list" && prev.detail === next.detail) return "detail";
  const jump = activeJump(prev);
  if (jump && next.retraced === jump) return { jump };
}

function changed(prev: Store, next: Store) {
  if (prev.module === "devices") return prev.drawer !== next.drawer;
  if (prev.module === "tasks") return prev.task !== next.task;
  if (prev.module === "settings") return prev.settingsPage !== next.settingsPage || prev.settingsGroup !== next.settingsGroup;
  return prev.page !== next.page || prev.detail !== next.detail || prev.trail !== next.trail;
}

/** Publish only transitions. No server calls or native history entries. */
export function watchNavigation() {
  ahead.length = 0;
  let last = navigation();
  currentPlatform().setNavigation(last.back, last.forward);
  const publish = (next: Store) => {
    const now = navigation(next);
    if (now.back !== last.back || now.forward !== last.forward) currentPlatform().setNavigation(now.back, now.forward);
    last = now;
  };
  const offPlugins = usePluginPages.subscribe((s, prev) => {
    if (s.page !== prev.page) publish(useStore.getState());
  });
  const off = useStore.subscribe((next, prev) => {
    if (prev.module !== next.module || prev.domain !== next.domain || prev.tier !== next.tier || prev.first !== next.first || prev.dataset !== next.dataset) {
      ahead.length = 0;
    } else if (!restoring && changed(prev, next)) {
      const step = returned(prev, next);
      if (step) ahead.push(step);
      else ahead.length = 0;
    }
    publish(next);
  });
  return () => {
    offPlugins();
    off();
  };
}
