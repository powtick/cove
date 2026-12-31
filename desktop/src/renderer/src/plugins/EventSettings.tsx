import type { Plugin, PluginEvent, PluginEventType, PluginInboxRule } from "@cove/backend/ops";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { useModuleDomains } from "../nav/modules";
import { openTask, startTask, useTasks } from "../tasks/store";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { ask } from "./api";
import { RowFailure } from "./Parts";
import { attempt, usePluginPages } from "./store";

type Source = NonNullable<PluginEvent["source"]>;
const row = "flex min-h-option min-w-0 items-center justify-between gap-2 px-2 text-base";
const button = "flex min-w-0 items-center gap-1 rounded-item text-base outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring";

/** Keep filters editable even after their last event has expired. */
export function SourcePicker({
  label,
  observed,
  selected,
  onChange,
  disabled = false,
}: {
  label: string | undefined;
  observed: readonly Source[];
  selected: Source[];
  onChange: (sources: Source[]) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const options = new Map([...selected, ...observed].map((s) => [s.id, s]));
  if (options.size <= 1 && !selected.length) return null;
  const name = label || t("eventsUI.source");
  const all = t("eventsUI.all");
  return (
    <div className={row}>
      <span className="shrink-0">{name}</span>
      <DropMenu
        label={name}
        disabled={disabled}
        align="end"
        className={button}
        trigger={
          <>
            <span className="truncate">{selected.map((s) => options.get(s.id)?.name).join(" · ") || all}</span>
            <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
          </>
        }
        menu={
          <>
            <MenuItem checked={!selected.length} disabled={disabled} onClick={() => onChange([])}>
              {all}
            </MenuItem>
            {[...options.values()].map((s) => {
              const active = selected.some((other) => other.id === s.id);
              return (
                <MenuItem key={s.id} closeOnClick={false} checked={active} disabled={disabled} onClick={() => onChange(active ? selected.filter((other) => other.id !== s.id) : [...selected, s])}>
                  {s.name}
                </MenuItem>
              );
            })}
          </>
        }
      />
    </div>
  );
}
export function EventSettings({ domain, plugin, type, rule, sources }: { domain: string; plugin: Plugin; type: PluginEventType; rule: PluginInboxRule | undefined; sources: readonly Source[] }) {
  const t = useT();
  const inbox = useModuleDomains("inbox");
  const tasks = useModuleDomains("automations");
  const related = useTasks((s) => s.tasks).filter((task) => task.domain === domain && task.event?.plugin === plugin.id && task.event.types.includes(type.type));
  const at = `rule:${plugin.id}:${type.type}`;
  const busy = usePluginPages((s) => !!s.busy[at]);
  const [pending, setPending] = useState<{ base: PluginInboxRule | undefined; value: PluginInboxRule | undefined }>();
  const active = pending && pending.base === rule ? pending.value : rule;
  const save = (enabled: boolean, filter: Source[] = []) => {
    const next = { type: type.type, ...(filter.length && { sources: filter }) };
    setPending({ base: rule, value: enabled ? next : undefined });
    runDetached(
      "plugins.inbox",
      attempt(at, () => ask(domain, "plugin/update", { plugin: plugin.id, version: plugin.version, inbox: { ...next, enabled } })).then((ok) => {
        if (!ok) setPending(undefined);
      }),
    );
  };
  return (
    <>
      <div className="my-1 empty:hidden flex flex-col divide-y divide-hair2 overflow-hidden rounded-card shadow-raised bg-surface text-text">
        {(!inbox || inbox.includes(domain)) && (
          <>
            <div className={row}>
              {t("eventsUI.enabled")}
              <Switch checked={!!active} disabled={busy} label={t("eventsUI.enabled")} onChange={save} />
            </div>
            {active && <SourcePicker label={type.source_name} selected={active.sources ?? []} observed={sources} disabled={busy} onChange={(list) => save(true, list)} />}
          </>
        )}
        {(!tasks || tasks.includes(domain)) && (
          <>
            {related.map((task) => (
              <button key={task.id} type="button" className={row + " hover:bg-fill"} onClick={() => openTask(task.id)}>
                {t("tasks.title")}
                <span className={button}>
                  <span className="truncate">{task.name}</span>
                  <Icon icon={ChevronRight} className="size-icon-sm text-text3" />
                </span>
              </button>
            ))}
            <button
              type="button"
              className={row + " text-link hover:bg-fill"}
              onClick={() => startTask({ domain, event: { plugin: plugin.id, types: [type.type], name: type.name, prompt: type.prompt ?? "" } })}
            >
              <span className="flex items-center gap-1">
                <Icon icon={Plus} className="size-icon-sm" />
                {t("tasks.new")}
              </span>
            </button>
          </>
        )}
      </div>
      <RowFailure at={at} />
    </>
  );
}
