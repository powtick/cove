import type { Plugin, PluginAccount, PluginEventType } from "@cove/backend/ops";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { ask, usePlugins } from "../plugins/api";
import { SourcePicker } from "../plugins/EventSettings";
import { PluginIcon } from "../plugins/Parts";
import { AccountPicker } from "../plugins/PluginMenu";
import type { Task } from "../shared";
import { DropMenu, MenuItem, SubMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { Field } from "./RuleFields";

type Filter = NonNullable<Task["event"]>;
const manifests = new Map<string, Promise<PluginEventType[]>>();
/** Fetch a manifest once per installed version, including for tasks in the sidebar. */
function typesOf(domain: string, id: string, version: string) {
  const key = JSON.stringify([domain, id, version]);
  const pending = manifests.get(key);
  if (pending) return pending;
  const types = ask(domain, "plugin/get", { plugin: id }).then((r) => r.manifest.events);
  manifests.set(key, types);
  types.catch(() => manifests.delete(key));
  return types;
}
const on = (plugins: readonly Plugin[]) => plugins.filter((p) => (p.accounts?.length ? p.accounts.some((a) => a.state !== "disabled") : p.state !== "disabled"));

/** A plugin that sends events, and which. */
export interface Sender {
  readonly plugin: Plugin;
  readonly types: readonly PluginEventType[];
}

/** The plugins an automation can start on, once they are read. */
export function useSenders(domain: string): readonly Sender[] {
  const plugins = on(usePlugins(domain));
  const [read, show] = useState<ReadonlyMap<string, readonly PluginEventType[]>>(new Map());
  const versions = plugins.map((p) => `${p.id} ${p.installed_version}`).join("\n");
  useEffect(() => {
    let current = true;
    for (const one of versions.split("\n").filter(Boolean)) {
      const [id = "", version = ""] = one.split(" ");
      runDetached(
        "tasks.senders",
        typesOf(domain, id, version).then((types) => {
          if (current) show((before) => new Map(before).set(id, types));
        }),
      );
    }
    return () => {
      current = false;
    };
  }, [domain, versions]);
  return plugins.flatMap((plugin) => {
    const types = read.get(plugin.id);
    return types?.length ? [{ plugin, types }] : [];
  });
}

export function useEventType(domain: string, event: Filter | undefined) {
  const t = useT();
  const plugin = on(usePlugins(domain)).find((p) => p.id === event?.plugin);
  const id = plugin?.id;
  const v = plugin?.installed_version;
  const [loaded, setLoaded] = useState<{ id: string; events: readonly PluginEventType[] }>();
  useEffect(() => {
    if (!id || !v) return;
    let current = true;
    runDetached(
      "tasks.event",
      typesOf(domain, id, v).then((events) => {
        if (current) setLoaded({ id, events });
      }),
    );
    return () => {
      current = false;
    };
  }, [domain, id, v]);
  const types = loaded?.id === id ? loaded?.events : undefined;
  const selected = types?.filter((k) => event?.types.includes(k.type));
  const missing = !!event && (!plugin || (!!types && (!selected?.length || event.types.length !== selected.length)));
  const comma = t("plugins.comma");
  const label = selected?.map((k) => k.name).join(comma) || event?.types.join(comma) || "";
  const title = event?.unavailable ? t("plugins.removedAccount") : missing ? t("eventsUI.missing") : [plugin?.name, label].filter(Boolean).join(" · ");
  return { plugin, selected, label, missing, title };
}

export type Catalog = ReturnType<typeof useEventType>;

/** Where the kinds' events came from lately; what was known stays until the next answer. */
function useSources(domain: string, { plugin, types }: Filter) {
  const [observed, show] = useState<readonly PluginAccount[]>([]);
  useEffect(() => {
    if (!plugin) return;
    let current = true;
    runDetached(
      "tasks.sources",
      Promise.all(types.map((type) => ask(domain, "plugin/events", { plugin, limit: 1, type, with_sources: true }))).then((pages) => {
        if (current) show(pages.flatMap((p) => p.sources ?? []));
      }),
    );
    return () => {
      current = false;
    };
  }, [domain, plugin, types]);
  return observed;
}

/** Which events start it: the plugins that send some, and one level on what each sends, of one plugin as many as wanted. */
export function EventFields({
  domain,
  event,
  senders,
  catalog,
  change,
}: {
  domain: string;
  event: Filter;
  senders: readonly Sender[];
  catalog: Catalog;
  change: (event: Filter, picked?: PluginEventType) => void;
}) {
  const t = useT();
  const observed = useSources(domain, event);
  const pick = ({ plugin: { id }, types }: Sender, picked: PluginEventType) => {
    const { type } = picked;
    if (id !== event.plugin) return change({ plugin: id, types: [type] }, picked);
    // A version without one of them leaves that one behind.
    const now = event.types.filter((k) => types.some((one) => one.type === k));
    const next = now.includes(type) ? now.filter((k) => k !== type) : [...now, type];
    // The last one stays.
    if (next.length > 0) change({ ...event, types: next });
  };
  return (
    <>
      <Field label={t("eventsUI.event")}>
        <DropMenu
          label={t("eventsUI.event")}
          align="end"
          disabled={senders.length === 0}
          className="flex min-w-0 items-center gap-1 rounded-item text-base text-text hover:bg-fill"
          trigger={
            <>
              <span className="truncate">{catalog.missing ? t("eventsUI.missing") : catalog.label}</span>
              <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
            </>
          }
          menu={senders.map((sender) => {
            const { id, name, icon, account } = sender.plugin;
            const mine = id === event.plugin;
            return (
              <SubMenu
                key={id}
                mark={<PluginIcon domain={domain} icon={icon} inline />}
                checked={mine}
                label={[name, sender.plugin.accounts?.length ? (sender.plugin.accounts.length === 1 ? sender.plugin.accounts[0]?.name : undefined) : account?.name].filter(Boolean).join(" · ")}
                menu={sender.types.map((type) => (
                  <MenuItem key={type.type} checked={mine && event.types.includes(type.type)} closeOnClick={false} onClick={() => pick(sender, type)}>
                    {type.name}
                  </MenuItem>
                ))}
              />
            );
          })}
        />
      </Field>
      {catalog.plugin && (
        <AccountPicker
          form
          plugin={catalog.plugin}
          value={event.account}
          unavailable={!!event.unavailable}
          choose={(account) => change({ plugin: event.plugin, types: event.types, ...(account && { account }) })}
        />
      )}
      {!event.unavailable && (
        <SourcePicker
          accounts={catalog.plugin?.accounts?.filter((a) => !event.account || a.id === event.account)}
          label={catalog.selected?.[0]?.source_name}
          selected={event.sources ?? []}
          observed={observed.filter((s) => !event.account || s.account === event.account)}
          onChange={(list) => {
            const { sources: _, ...all } = event;
            change(list.length ? { ...event, sources: list } : all);
          }}
        />
      )}
    </>
  );
}
export function AttachedEvent({ domain, catalog }: { domain: string; catalog: Catalog }) {
  return (
    <span data-attached-event="" className="mt-1 ml-2 flex h-row max-w-full min-w-0 items-center gap-1 self-start rounded-item bg-fill px-1 text-small">
      <PluginIcon domain={domain} icon={catalog.plugin?.icon} inline />
      <span className="truncate">{catalog.label}</span>
    </span>
  );
}
