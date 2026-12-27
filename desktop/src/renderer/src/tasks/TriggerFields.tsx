import { TASK_RUNNING_MAX } from "@cove/backend/ops";
import { Clock } from "lucide-react";
import { useT } from "../i18n";
import { describeRule } from "../shared";
import { useStore } from "../store";
import { Select } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Field, RuleFields } from "./RuleFields";
import { isRule, KINDS, switchKind } from "./rule";
import type { Draft } from "./TaskEditor";
import { useNearTime } from "./TaskParts";
import type { Times } from "./use-times";

/** What becomes of a time that comes while a run goes on: it waits, is left out, or runs next to it, up to that many. */
type WhileRunning = Draft["full"] | number;
const WHILE_RUNNING: readonly WhileRunning[] = ["queue", "skip", ...Array.from({ length: TASK_RUNNING_MAX - 1 }, (_, i) => i + 2)];
/** A session takes one message at a time. */
const ONE_AT_A_TIME = WHILE_RUNNING.filter((to) => typeof to === "string");
const chosen = ({ parallel, full }: Pick<Draft, "parallel" | "full">): WhileRunning => (parallel > 1 ? parallel : full);
const choose = (to: WhileRunning): Pick<Draft, "parallel" | "full"> => (typeof to === "number" ? { parallel: to, full: "queue" } : { parallel: 1, full: to });

/** When it runs: the rule in words, its fields, the next times, and what happens when a run is still under way. */
export function TriggerFields({ draft, times, onChange }: { draft: Draft; times: Times; onChange: (to: Partial<Draft>) => void }) {
  const t = useT();
  const near = useNearTime();
  const { now, time_zone: local } = useStore((s) => s.snap);
  const { rule, tz, action } = draft;
  const valid = isRule(rule) && !times.invalid;
  return (
    <div className="flex flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface shadow-raised">
      <div className="flex min-h-option items-center gap-1 px-2">
        <Icon icon={Clock} className="text-text2" />
        <span className={`min-w-0 flex-1 truncate text-base ${valid ? "text-text" : "text-err"}`}>{valid ? describeRule(rule, tz, t, local) : t("tasks.rule.invalid")}</span>
        <Select label={t("tasks.repeat")} value={rule.kind} options={KINDS} name={(kind) => t(`tasks.kinds.${kind}`)} onChange={(kind) => onChange({ rule: switchKind(rule, kind, tz, now) })} />
      </div>
      <RuleFields rule={rule} tz={tz} onChange={(next) => onChange({ rule: next })} onZone={(zone) => onChange({ tz: zone })} />
      {valid && times.at.length > 0 && (
        <div className="flex min-h-option flex-wrap items-center gap-x-2 px-2 text-small text-text2">
          <span className="text-text3">{t("tasks.upcoming")}</span>
          {times.at.map((at) => (
            <span key={at}>{near(at)}</span>
          ))}
        </div>
      )}
      <Field label={t("tasks.busy")}>
        <Select
          label={t("tasks.busy")}
          value={action.kind === "new" ? chosen(draft) : draft.full}
          options={action.kind === "new" ? WHILE_RUNNING : ONE_AT_A_TIME}
          name={(to) => (typeof to === "number" ? t("tasks.atOnce", { n: to }) : t(to === "skip" ? "detail.skip" : "detail.queue"))}
          onChange={(to) => onChange(choose(to))}
        />
      </Field>
    </div>
  );
}
