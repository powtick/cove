import { Pause } from "lucide-react";
import { useT } from "../i18n";
import { isUsable, type Translate } from "../shared";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { taskActions } from "./actions";
import { useTasks } from "./store";

/* “Pause All”: every automation of a domain held at once, each keeping its own pause. */

export const useHeld = (domain: string) => useTasks((s) => s.held.includes(domain));

/** Holding every automation of a domain can be undone at once; it is asked for because the row of each looks as before. */
export function askHold(t: Translate, domain: string) {
  const { domains } = useStore.getState().snap;
  const name = domains.find((d) => d.id === domain)?.name ?? "";
  useConfirm.getState().open({
    title: domains.length > 1 ? t("tasks.pauseAllOf", { domain: name }) : t("tasks.pauseAllAsk"),
    body: t("tasks.pauseAllCost"),
    action: t("tasks.pauseAll"),
    safe: true,
    run: () => taskActions.hold(domain, true),
  });
}

/** Every automation of the domain is paused: said once, over them, with the way back. */
export function Held({ domain }: { domain: string }) {
  const t = useT();
  const held = useHeld(domain);
  const out = useStore((s) => !isUsable(s.snap, domain));
  if (!held) return null;
  return (
    <div role="status" className="flex min-h-option items-center gap-1 rounded-card bg-fill2 pr-1 pl-2 text-base text-text">
      <Icon icon={Pause} className="text-text2" />
      <span className="flex-1">{t("tasks.allPaused")}</span>
      <Button disabled={out} onClick={() => taskActions.hold(domain, false)}>
        {t("tasks.resume")}
      </Button>
    </div>
  );
}
