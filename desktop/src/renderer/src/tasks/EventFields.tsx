import type { PluginAccount, PluginEventType } from "@cove/backend/ops";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { ask, usePlugins } from "../plugins/api";
import { SourcePicker } from "../plugins/EventSettings";
import { PluginIcon } from "../plugins/Parts";
import type { Task } from "../shared";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { Field } from "./RuleFields";

type Filter = NonNullable<Task["event"]>;
const manifests = new Map<string, Promise<PluginEventType[]>>();
/** Fetch a manifest once per installed version, including for tasks in the sidebar. */
function read(domain: string, id: string, version: string) {
  const key = JSON.stringify([domain, id, version]);
  const pending = manifests.get(key);
  if (pending) return pending;
  const types = ask(domain, "plugin/get", { plugin: id }).then((r) => r.manifest.events);
  manifests.set(key, types);
  types.catch(() => manifests.delete(key));
  return types;
}
export function useEventType(domain: string, event: Filter | undefined) {
  const t = useT();
  const plugins = usePlugins(domain).filter((p) => p.state !== "disabled");
  const plugin = plugins.find((p) => p.id === event?.plugin);
  const id = plugin?.id;
  const v = plugin?.installed_version;
  const [loaded, setLoaded] = useState<{ id: string; events: PluginEventType[] }>();
  useEffect(() => {
    if (!id || !v) return;
    let current = true;
    runDetached(
      "tasks.event",
      read(domain, id, v).then((events) => {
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
  const label = selected?.map((k) => k.name).join(" · ") || event?.types.join(" · ") || "";
  const title = missing ? t("eventsUI.missing") : [plugin?.name, label].filter(Boolean).join(" · ");
  return { plugins, plugin, types, selected, label, missing, title };
}

export type Catalog = ReturnType<typeof useEventType>;
export function EventFields({ domain, event, catalog, change }: { domain: string; event: Filter; catalog: Catalog; change: (event: Filter, prompt?: string) => void }) {
  const t = useT();
  const { plugins, plugin, types, selected, label } = catalog;
  const [observed, show] = useState<PluginAccount[]>([]);
  const ids = event.types;
  const id = event.plugin;
  useEffect(() => {
    let current = true;
    show([]);
    if (id)
      runDetached(
        "tasks.sources",
        Promise.all(ids.map((type) => ask(domain, "plugin/events", { plugin: id, limit: 1, type, with_sources: true }))).then((pages) => {
          if (current) show(pages.flatMap((p) => p.sources ?? []));
        }),
      );
    return () => {
      current = false;
    };
  }, [domain, id, ids]);
  const pick = async (key: string) => {
    const chosen = plugins.find((p) => p.id === key);
    if (!chosen) return;
    const [first] = await read(domain, key, chosen.installed_version);
    change({ plugin: key, types: first ? [first.type] : [] }, first?.prompt);
  };
  const text = "flex min-w-0 items-center gap-1 rounded-item text-base text-text hover:bg-fill";
  const chevron = <Icon icon={ChevronDown} className="size-icon-sm text-text3" />;
  return (
    <>
      <Field label={t("eventsUI.plugin")}>
        <DropMenu
          label={t("eventsUI.plugin")}
          align="end"
          className={text}
          trigger={
            <>
              <span className="truncate">{plugin?.name ?? t("eventsUI.missing")}</span>
              {chevron}
            </>
          }
          menu={plugins.map((p) => (
            <MenuItem key={p.id} checked={id === p.id} onClick={() => runDetached("tasks.plugin", pick(p.id))}>
              {[p.name, p.account?.name].filter(Boolean).join(" · ")}
            </MenuItem>
          ))}
        />
      </Field>
      <Field label={t("eventsUI.event")}>
        <DropMenu
          label={t("eventsUI.event")}
          align="end"
          className={text}
          disabled={!types?.length}
          trigger={
            <>
              <span className="truncate">{label || t("eventsUI.missing")}</span>
              {chevron}
            </>
          }
          menu={types?.map((type) => {
            const checked = ids.includes(type.type);
            return (
              <MenuItem
                key={type.type}
                checked={checked}
                disabled={checked && ids.length === 1}
                closeOnClick={false}
                onClick={() => change({ ...event, types: checked ? ids.filter((k) => k !== type.type) : [...ids, type.type] }, type.prompt)}
              >
                {type.name}
              </MenuItem>
            );
          })}
        />
      </Field>
      <SourcePicker label={selected?.[0]?.source_name} selected={event.sources ?? []} observed={observed} onChange={(list) => change({ ...event, sources: list.length ? list : undefined })} />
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

export async function firstFilter(domain: string, { plugins }: Catalog) {
  for (const p of plugins) {
    const [type] = await read(domain, p.id, p.installed_version);
    if (type) return { filter: { plugin: p.id, types: [type.type] }, prompt: type.prompt };
  }
  return { filter: { plugin: "", types: [] }, prompt: undefined };
}
