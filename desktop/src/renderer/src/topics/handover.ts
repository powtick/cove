// The page a topic's next main session is started on (topics §5): the new-session page at the main one's place, with a
// first message that hands its work over. The user may change it or take it out; nothing else is added.

import { useState } from "react";
import { scoped, unscoped } from "../data/view";
import { draftSelections, drafts } from "../detail/drafts";
import { useT } from "../i18n";
import { sessionTitle, type Topic } from "../shared";
import { useStore } from "../store";

/** Kept apart from the new-session page's draft, and started over once the topic has another main session. */
const draftOf = (topic: Topic): string => scoped(topic.id, topic.main);

/** The draft the page writes in, with the handover in it unless something is written there already. */
export function useHandover(topic: Topic | undefined): string | undefined {
  const t = useT();
  const [key] = useState(() => {
    if (!topic) return undefined;
    const key = draftOf(topic);
    const { sessions, archived } = useStore.getState().snap;
    const main = sessions.find((s) => s.id === topic.main) ?? archived.find((s) => s.id === topic.main);
    if (main && !drafts.get(key)?.trim()) {
      const text = t("topics.handover", { title: sessionTitle(main, t), id: unscoped(main.id)?.id ?? main.id });
      drafts.set(key, text);
      draftSelections.set(key, { start: text.length, end: text.length, direction: "none" });
    }
    return key;
  });
  return key;
}
