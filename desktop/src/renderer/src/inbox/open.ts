import { runDetached } from "../../../shared/detached";
import { markSeenOnHub } from "../data/actions";
import { live } from "../data/live";
import { pointAt } from "../data/notice-open";
import { keep, lookUp } from "../data/peers";
import { dismissEvent, showEvent } from "../events/panel";
import { asyncQuestion, type Matter, matterSession } from "../shared";
import { useStore } from "../store";
import { openTask } from "../tasks/store";
import { seeSample } from "./sample";
import { openDecision } from "./store";

/**
 * Opens an entry (inbox §4): its session in the drawer, at the card or the background agent it is about. A run that has
 * no session opens its automation. What ended leaves Unread once it is looked at; the rest stays.
 */
export function openEntry(entry: Matter): void {
  if (entry.event && entry.plugin)
    return showEvent({ domain: entry.domain, plugin: entry.plugin, id: entry.request, entry: entry.id, row: entry.id, title: entry.title, icon: entry.pluginIcon, name: entry.pluginName });
  dismissEvent();
  openDecision(entry.card === "plugin" ? entry.id : undefined);
  if (entry.card === "plugin") {
    useStore.getState().closeBeside();
    if (live && entry.session && !matterSession(useStore.getState().snap, entry)) {
      const session = entry.session;
      runDetached(
        "inbox.lookup",
        lookUp(live, session).then(() => keep(session)),
      );
    }
    return;
  }
  const { session, task } = entry;
  if (session === undefined) {
    if (task !== undefined) openTask(task);
    return;
  }
  if (!entry.seen) look(entry, session);
  pointAt(session, entry.root, entry.kind === "pending" ? entry.request : undefined, asyncQuestion(entry));
  const { snap, openBeside } = useStore.getState();
  if (!live || matterSession(snap, entry)) return openBeside(session);
  // One closed long ago is not in the lists: it is read by its id first.
  const found = lookUp(live, session).then(() => {
    keep(session);
    // The person can be on another page by now.
    if (useStore.getState().module === "inbox") useStore.getState().openBeside(session);
  });
  runDetached("inbox.open", found);
}

function look(entry: Matter, session: string): void {
  if (!live) return seeSample(entry);
  const now = new Date().toISOString();
  markSeenOnHub(session, now > entry.at ? now : entry.at);
}
