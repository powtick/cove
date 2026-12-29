import { useT } from "../i18n";
import { StatusMark } from "../marks/AgentMark";
import { type Topic, topicState } from "../shared";
import { useStore } from "../store";

/** What a topic's row ends with (topics §1): how many of its sessions wait for the user, else its most urgent state. */
export function TopicMark({ topic }: { topic: Topic }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const { lead, waiting } = topicState(snap, topic);
  if (waiting > 0)
    return (
      <span role="img" aria-label={t("nav.labelWith", { name: String(waiting), state: t("state.needs_you") })} className="topic-waits">
        {waiting}
      </span>
    );
  return lead ? <StatusMark attention={lead.attention} offline={lead.offline} /> : null;
}
