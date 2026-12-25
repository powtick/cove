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

/** 1: the next run queues. Above it, that many go on at once and the rest queue. */
const AT_ONCE = Array.from({ length: TASK_RUNNING_MAX }, (_, i) => i + 1);

/** When it runs: the rule in words, its fields, the next times, and what happens when a run is still under way. */
export function TriggerFields({ draft, times, onChange }: { draft: Draft; times: Times; onChange: (to: Partial<Draft>) => void }) {
  const t = useT();
  const near = useNearTime();
  const { now, time_zone: local } = useStore((s) => s.snap);
  const { rule, tz, parallel, action } = draft;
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
      {/* A session takes one message at a time: there is nothing to choose. */}
      {action.kind === "new" && (
        <Field label={t("tasks.busy")}>
          <Select label={t("tasks.busy")} value={parallel} options={AT_ONCE} name={(n) => (n === 1 ? t("detail.queue") : t("tasks.atOnce", { n }))} onChange={(n) => onChange({ parallel: n })} />
        </Field>
      )}
    </div>
  );
}
