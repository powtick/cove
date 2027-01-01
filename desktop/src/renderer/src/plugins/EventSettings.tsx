import type { Plugin, PluginEvent, PluginEventType, PluginInboxRule } from "@cove/backend/ops";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { useModuleDomains } from "../nav/modules";
import { openTask, startTask, useTasks } from "../tasks/store";
import { DropMenu, MenuGroup, MenuItem } from "../ui/ContextMenu";
import { Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { ask, useReady } from "./api";
import { RowFailure } from "./Parts";
import { usePluginPages } from "./store";

type Source = NonNullable<PluginEvent["source"]>;
const row = "flex min-h-option min-w-0 items-center justify-between gap-2 px-2 text-base";
const button = "flex min-w-0 items-center gap-1 rounded-item text-base outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring";

/** Keep filters editable even after their last event has expired. */
export function SourcePicker({
  label,
  observed,
  accounts,
  account,
  selected,
  onChange,
  disabled = false,
}: {
  label: string | undefined;
  accounts: Plugin["accounts"];
  account?: string | undefined;
  observed: readonly Source[];
  selected: Source[];
  onChange: (sources: Source[]) => void;
  disabled?: boolean;
}) {
  const t = useT();
  // In one order whatever is picked: no row moves under the pointer.
  const key = (s: Source) => JSON.stringify([s.account, s.id]);
  const options = new Map([...observed, ...selected].sort((a, b) => a.name.localeCompare(b.name)).map((s) => [key(s), s]));
  if ((!options.size || (options.size === 1 && (accounts?.length ?? 0) <= 1)) && !selected.length && !account) return null;
  const name = label || t("eventsUI.source");
  const all = t("eventsUI.all");
  const scope = account && (accounts?.find((a) => a.id === account)?.name ?? account);
  const item = (s: Source) => {
    const active = selected.some((other) => key(other) === key(s));
    return (
      <MenuItem key={key(s)} closeOnClick={false} checked={active} disabled={disabled} onClick={() => onChange(active ? selected.filter((other) => key(other) !== key(s)) : [...selected, s])}>
        {s.name}
      </MenuItem>
    );
  };
  const list = [...options.values()];
  const nameOf = (s: Source) => [accounts && accounts.length > 1 && accounts.find((a) => a.id === s.account)?.name, s.name].filter(Boolean).join(" · ");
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
            <span className="truncate">{selected.map(nameOf).join(t("plugins.comma")) || scope || all}</span>
            <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
          </>
        }
        menu={
          <>
            <MenuItem closeOnClick={false} checked={!selected.length && !account} disabled={disabled} onClick={() => onChange([])}>
              {all}
            </MenuItem>
            {accounts && accounts.length > 1
              ? accounts.map((a) => {
                  const group = list.filter((s) => s.account === a.id);
                  return group.length ? (
                    <MenuGroup key={a.slot} label={a.name}>
                      {group.map(item)}
                    </MenuGroup>
                  ) : null;
                })
              : list.map(item)}
          </>
        }
      />
    </div>
  );
}

type Rule = PluginInboxRule | undefined;
/** A kind's rule as it was last read, and the plugin's version then. */
export interface RuleRead {
  readonly rule: Rule;
  readonly version: number;
}

/**
 * Whether a kind of event goes to the inbox, and from which sources. A press shows at once and locks nothing: the last one
 * counts, and those before it that have not gone yet never do. Refused, it is again what the hub has.
 */
function useRule(domain: string, plugin: Plugin, type: string, { rule, version: read }: RuleRead) {
  /** What was pressed and has no answer yet. */
  const [wanted, want] = useState<{ readonly rule: Rule }>();
  /** The hub's answer, until the plugin is read again. */
  const [answered, answer] = useState<RuleRead>();
  const next = useRef<{ readonly rule: Rule; readonly at: string } | undefined>(undefined);
  const sending = useRef(false);
  const version = useRef(plugin.version);
  version.current = Math.max(version.current, plugin.version);
  const now = answered && answered.version > read ? answered.rule : rule;
  const send = async () => {
    sending.current = true;
    while (next.current) {
      const { rule: value, at } = next.current;
      next.current = undefined;
      try {
        const inbox = { ...(value ?? { type }), enabled: value !== undefined };
        const { plugin: after } = await ask(domain, "plugin/update", { plugin: plugin.id, version: version.current, inbox });
        version.current = after.version;
        answer({ rule: value, version: after.version });
      } catch (error) {
        // What was pressed since goes on; else it is told where it was pressed.
        if (!next.current) usePluginPages.setState({ failure: { at, error } });
      }
    }
    sending.current = false;
    want(undefined);
  };
  const set = (value: Rule, at: string) => {
    usePluginPages.setState({ failure: null });
    want({ rule: value });
    next.current = { rule: value, at };
    if (!sending.current) runDetached("plugins.inbox", send());
  };
  return { now, shown: wanted ? wanted.rule : now, set };
}

export function EventSettings({ domain, plugin, type, rule, sources }: { domain: string; plugin: Plugin; type: PluginEventType; rule: RuleRead; sources: readonly Source[] }) {
  const t = useT();
  const inbox = useModuleDomains("inbox");
  const tasks = useModuleDomains("automations");
  const ready = useReady(domain);
  const related = useTasks((s) => s.tasks).filter((task) => task.domain === domain && task.event?.plugin === plugin.id && task.event.types.includes(type.type));
  const at = `rule:${plugin.id}:${type.type}`;
  const { now, shown, set } = useRule(domain, plugin, type.type, rule);
  const save = (from: readonly Source[]) => ({ type: type.type, ...(from.length > 0 && { sources: [...from] }) });
  return (
    <div className="my-1 flex flex-col divide-y divide-hair2 overflow-hidden rounded-card bg-surface text-text shadow-raised empty:hidden">
      {(!inbox || inbox.includes(domain)) && (
        <>
          <div>
            <div className={row}>
              {t("eventsUI.enabled")}
              <Switch checked={shown !== undefined} disabled={!ready} label={t("eventsUI.enabled")} onChange={(on) => set(on ? save([]) : undefined, at)} />
            </div>
            <Told at={at} />
          </div>
          {/* Only once the hub has it: refused, it was never there. */}
          {now && (
            <div className="empty:hidden">
              <SourcePicker
                accounts={plugin.accounts}
                account={(shown ?? now).account}
                label={type.source_name}
                selected={(shown ?? now).sources ?? []}
                observed={sources}
                disabled={!ready}
                onChange={(list) => set(save(list), at + ":sources")}
              />
              <Told at={at + ":sources"} />
            </div>
          )}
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
          <button type="button" className={row + " hover:bg-fill"} onClick={() => startTask({ domain, event: { plugin: plugin.id, types: [type.type], name: type.name, prompt: type.prompt ?? "" } })}>
            <span className="flex items-center gap-1">
              <Icon icon={Plus} className="text-text2" />
              {t("tasks.new")}
            </span>
          </button>
        </>
      )}
    </div>
  );
}

const Told = ({ at }: { at: string }) => (
  <div className="px-2 pb-1 empty:hidden">
    <RowFailure at={at} />
  </div>
);
