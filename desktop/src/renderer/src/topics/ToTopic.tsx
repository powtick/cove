import { ListTree } from "lucide-react";
import { useT } from "../i18n";
import { topicOfSession } from "../shared";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";

/** Leads out of another page's drawer to its session's topic. */
export function ToTopic({ session }: { session: string }) {
  const t = useT();
  const topic = useStore((s) => topicOfSession(s.snap, session));
  return topic && <IconButton icon={ListTree} label={t("topics.open", { name: topic.name })} onClick={() => useStore.getState().openTopic(topic.id, session)} />;
}
