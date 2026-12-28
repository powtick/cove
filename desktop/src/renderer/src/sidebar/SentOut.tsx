import { useT } from "../i18n";
import { StatusMark } from "../marks/AgentMark";
import type { SessionNode } from "../shared";
import { Chevron } from "./Rows";

/**
 * How many sessions a session sent out, all the way down: pressed, it folds them under it or opens them again. `lead`:
 * folded, the one among them that waits for the user or failed, whose dot it shows. The arrow keys on the row do the same.
 */
export function SentOut({ count, open, lead, onToggle }: { count: number; open: boolean; lead: SessionNode | null; onToggle: () => void }) {
  const t = useT();
  const said = t("topics.sent", { n: count });
  return (
    <button
      type="button"
      tabIndex={-1}
      data-sent-out={count}
      aria-expanded={open}
      aria-label={lead ? t("nav.labelWith", { name: said, state: t(`state.${lead.attention}`) }) : said}
      title={said}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className="row-sent"
    >
      {lead && <StatusMark attention={lead.attention} />}
      {count}
      <Chevron open={open} />
    </button>
  );
}
