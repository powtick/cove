import { Check, Folder } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import { useT } from "../i18n";
import { type Snapshot, searchTargets, type Target } from "../shared";
import { Icon } from "../ui/Icon";
import { MenuFilter } from "../ui/MenuFilter";
import { MiddleText } from "../ui/MiddleText";
import { syncSpinElement } from "../ui/spinSync";

/** The project menu's typeahead: across a device's projects and their checkouts (components §11). */
export function ProjectFilter({ snap, target, onPick, children }: { snap: Snapshot; target: Target; onPick: (next: Target) => void; children: (hover: boolean) => ReactNode }) {
  const t = useT();
  const find = useCallback((query: string) => searchTargets(snap, target, query), [snap, target]);
  return (
    <MenuFilter
      find={find}
      keyOf={(item) => `${item.target.project ?? item.target.repo}/${item.target.branch}`}
      onPick={(item) => onPick(item.target)}
      row={(item) => (
        <>
          <Icon icon={Folder} className="shrink-0 text-text3" />
          <span className="truncate">{item.label}</span>
          {item.running && <span ref={syncSpinElement} className="dot shrink-0" data-attention="working" role="img" aria-label={t("newSession.running")} />}
          <span className="flex-1" />
          {item.detail && <MiddleText text={item.detail} keep={8} className="max-w-label shrink-0 pl-2 text-text3" />}
          {item.checked && <Icon icon={Check} className="shrink-0 text-text2" />}
        </>
      )}
    >
      {children}
    </MenuFilter>
  );
}
