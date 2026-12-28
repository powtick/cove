import { ArrowLeftRight, PencilLine, Ungroup } from "lucide-react";
import { useT } from "../i18n";
import type { Topic } from "../shared";
import { useStore } from "../store";
import { MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { askDissolve } from "./edit";

/** A topic's menu. `later`: once the menu has closed, for what takes the focus. */
export function TopicMenu({ topic, later }: { topic: Topic; later: (run: () => void) => void }) {
  const t = useT();
  const { renameTopic, replaceMain } = useStore.getState();
  return (
    <>
      <MenuItem icon={PencilLine} onClick={() => later(() => renameTopic(topic.id))}>
        {t("menu.rename")}
      </MenuItem>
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
