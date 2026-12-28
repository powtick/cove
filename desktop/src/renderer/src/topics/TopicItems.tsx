import { ListTree } from "lucide-react";
import { useT } from "../i18n";
import { type Session, topicOfSession } from "../shared";
import { useStore } from "../store";
import { MenuItem } from "../ui/ContextMenu";
import { askMakeTopic, canMakeTopic } from "./edit";

/** In a session's menus: to the topic it is in, unless that is the page on screen, or a topic made of it. `later`: once the menu has closed. */
export function TopicItems({ session, later }: { session: Session; later: (run: () => void) => void }) {
  const t = useT();
  const s = useStore.getState();
  const topic = topicOfSession(s.snap, session.id);
  if (topic) {
    if (s.module === "topics" && s.topicPage.kind === "topic" && s.topicPage.id === topic.id) return null;
    return (
      <MenuItem icon={ListTree} onClick={() => s.openTopic(topic.id, session.id)}>
        {t("topics.open", { name: topic.name })}
      </MenuItem>
    );
  }
  if (!canMakeTopic(s.snap, session)) return null;
  return (
    <MenuItem icon={ListTree} onClick={() => later(() => askMakeTopic(session.id))}>
      {t("topics.make")}
    </MenuItem>
  );
}
