import { ArrowLeftRight, Folder, PencilLine, Ungroup } from "lucide-react";
import { useT } from "../i18n";
import { type Topic, topicReposOn } from "../shared";
import { useStore } from "../store";
import { MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { askDissolve } from "./edit";
import { showRepos } from "./Repos";

/** A topic's menu. `later`: once the menu has closed, for what takes the focus. */
export function TopicMenu({ topic, later }: { topic: Topic; later: (run: () => void) => void }) {
  const t = useT();
  const repos = useStore((s) => topicReposOn(s.snap, topic.domain));
  const { renameTopic, replaceMain } = useStore.getState();
  return (
    <>
      <MenuItem icon={PencilLine} onClick={() => later(() => renameTopic(topic.id))}>
        {t("menu.rename")}
      </MenuItem>
      {repos && (
        <MenuItem icon={Folder} onClick={() => later(() => showRepos(topic.id))}>
          {t("topics.repos")}
        </MenuItem>
      )}
      <MenuItem icon={ArrowLeftRight} onClick={() => replaceMain(topic.id)}>
        {t("topics.replace")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={Ungroup} onClick={() => later(() => askDissolve(t, topic))}>
        {t("topics.dissolve")}
      </MenuItem>
    </>
  );
}
