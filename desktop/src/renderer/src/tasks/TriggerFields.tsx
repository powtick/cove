import { type PluginEventType, TASK_RUNNING_MAX } from "@cove/backend/ops";
import { Clock } from "lucide-react";
import { useT } from "../i18n";
import { PluginIcon } from "../plugins/Parts";
import { describeRule, writesCommands } from "../shared";
import { useStore } from "../store";
import { Select } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { type Catalog, EventFields, useSenders } from "./EventFields";
import { Card, Field, RuleFields } from "./RuleFields";
import { isRule, KINDS, switchKind } from "./rule";
import { useNearTime } from "./TaskParts";
import type { Times } from "./use-times";
import type { Draft } from "./written";

/** What becomes of a time that comes while a run goes on: it waits, is left out, or runs next to it, up to that many. */
type WhileRunning = Draft["full"] | number;
const WHILE_RUNNING: readonly WhileRunning[] = ["queue", "skip", ...Array.from({ length: TASK_RUNNING_MAX - 1 }, (_, i) => i + 2)];
const ONE_AT_A_TIME = WHILE_RUNNING.filter((to) => typeof to === "string");
const chosen = ({ parallel, full }: Pick<Draft, "parallel" | "full">): WhileRunning => (parallel > 1 ? parallel : full);
const choose = (to: WhileRunning): Pick<Draft, "parallel" | "full"> => (typeof to === "number" ? { parallel: to, full: "queue" } : { parallel: 1, full: to });

/** When it runs: the rule in words, its fields, the next times, and what happens when a run is still under way. */
export function TriggerFields({
  domain,
  catalog,
  draft,
  times,
  onChange,
  creating,
}: {
  creating: boolean;
  domain: string;
  catalog: Catalog;
  draft: Draft;
  times: Times;
  onChange: (to: Partial<Draft>) => void;
}) {
  const t = useT();
  const near = useNearTime();
  const { now, time_zone: local } = useStore((s) => s.snap);
  const { rule, tz, action, same } = draft;
  // A session takes one message at a time.
  const several = action.kind === "new" && (!same || writesCommands(action.agent));
  const { event } = draft;
  const valid = !event && isRule(rule) && !times.invalid;
  const senders = useSenders(domain);
  // One of them has to send some, and a command takes none.
  const events = event !== undefined || (senders.length > 0 && !(action.kind === "new" && writesCommands(action.agent)));
  const choices = events ? [...KINDS, "event" as const] : KINDS;
  // A new one says what the event suggests, until something else is written.
  const suggested = catalog.selected?.[0];
  const change = (filter: NonNullable<Draft["event"]>, picked?: PluginEventType) =>
    onChange({
      event: filter,
      ...(creating && picked && action.prompt === (suggested?.prompt ?? "") && { action: { ...action, prompt: picked.prompt ?? "" } }),
      ...(creating && picked && draft.name !== "" && draft.name === suggested?.name && { name: picked.name }),
    });
  const switchTo = (kind: (typeof choices)[number]) => {
    if (kind === "event") {
      const [first] = senders;
      const type = first?.types[0];
      if (!event && first && type) change({ plugin: first.plugin.id, types: [type.type] }, type);
    } else onChange({ event: undefined, rule: switchKind(rule, kind, tz, now) });
  };
  return (
    <Card>
      <div className="flex min-h-option items-center gap-1 px-2">
        {event ? (
          <>
            <PluginIcon domain={domain} icon={catalog.plugin?.icon} inline />
            <span className={`min-w-0 flex-1 truncate text-base ${catalog.missing ? "text-err" : "text-text"}`}>{catalog.title}</span>
          </>
        ) : (
          <>
            <Icon icon={Clock} className="text-text2" />
            <span className={`min-w-0 flex-1 truncate text-base ${valid ? "text-text" : "text-err"}`}>{valid ? describeRule(rule, tz, t, local) : t("tasks.rule.invalid")}</span>
          </>
        )}
        <Select
          label={t("tasks.repeat")}
          value={event ? "event" : rule.kind}
          options={choices}
          name={(kind) => (kind === "event" ? t("eventsUI.event") : t(`tasks.kinds.${kind}`))}
          onChange={switchTo}
        />
      </div>
      {event ? (
        <EventFields senders={senders} catalog={catalog} domain={domain} event={event} change={change} />
      ) : (
        <RuleFields rule={rule} tz={tz} onChange={(next) => onChange({ rule: next })} onZone={(zone) => onChange({ tz: zone })} />
      )}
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
          value={several ? chosen(draft) : draft.full}
          options={several ? WHILE_RUNNING : ONE_AT_A_TIME}
          name={(to) => (typeof to === "number" ? t("tasks.atOnce", { n: to }) : t(to === "skip" ? "detail.skip" : "detail.queue"))}
          onChange={(to) => onChange(choose(to))}
        />
      </Field>
    </Card>
  );
}
