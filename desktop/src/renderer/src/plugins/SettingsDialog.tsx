import type { Plugin, PluginConfigField, PluginOption, PluginSettings } from "@cove/backend/ops";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Block, Field, FormFoot, FormHead, Select, Switch, TextArea, TextField } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { ask, ownerOf } from "./api";
import { RowFailure } from "./Parts";
import { attempt, usePluginPages } from "./store";

type Value = PluginSettings[string];

interface Loaded {
  readonly version: number;
  readonly fields: readonly PluginConfigField[];
}

/** A plugin's settings: the plugin says which there are, Cove draws them and hands them back. Saving restarts it. */
export function SettingsBody({ domain, plugin, onClose }: { domain: string; plugin: Plugin; onClose: () => void }) {
  const t = useT();
  const account = ownerOf(plugin);
  const at = `settings:${plugin.id}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  const [loaded, setLoaded] = useState<Loaded>();
  const [values, setValues] = useState<PluginSettings>({});
  useEffect(() => {
    const read = async () => {
      const { manifest, settings, plugin: now } = await ask(domain, "plugin/get", { plugin: plugin.id, account });
      setValues(settings as PluginSettings);
      setLoaded({ version: now.accounts?.find((a) => a.id === account)?.version ?? now.version, fields: manifest.config });
    };
    runDetached("plugins.settings", attempt(at, read));
  }, [at, domain, plugin.id, account]);
  const ready = loaded !== undefined && !busy && loaded.fields.every((field) => !field.required || isSet(values[field.key]));
  const save = () =>
    loaded &&
    ready &&
    runDetached(
      "plugins.settings",
      attempt(at, async () => {
        await ask(domain, "plugin/update", { plugin: plugin.id, account, version: loaded.version, settings: cleaned(values) });
        onClose();
      }),
    );
  return (
    <div className="flex min-h-0 flex-col p-2" data-form="settings">
      <div className="form-fields max-h-dialog-browse-h overflow-y-auto">
        <FormHead title={t("plugins.settingsOf", { name: account ? (plugin.account?.name ?? plugin.name) : plugin.name })} />
        <fieldset disabled={busy} className="contents">
          {loaded?.fields.map((field, i) => (
            <Setting
              key={field.key}
              domain={domain}
              plugin={plugin.id}
              account={account}
              field={field}
              value={values[field.key]}
              last={i === loaded.fields.length - 1}
              onChange={(value) => setValues({ ...values, [field.key]: value })}
            />
          ))}
        </fieldset>
      </div>
      <RowFailure at={at} fallback="plugins.errors.save" />
      <FormFoot ready={ready} submit={t("tasks.save")} onClose={onClose} onDone={save} />
    </div>
  );
}

const isSet = (value: Value | undefined) => typeof value === "boolean" || (value !== undefined && value.length > 0 && (typeof value === "string" || value.some((one) => one !== "")));
/** A list is typed a line each; empty lines are not entries, but stay while it is typed. */
const lines = (text: string) => text.split("\n").map((line) => line.trim());
const cleaned = (values: PluginSettings): PluginSettings => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Array.isArray(value) ? value.filter((one) => one !== "") : value]));

interface SettingProps {
  readonly domain: string;
  readonly plugin: string;
  readonly account: string | undefined;
  readonly field: PluginConfigField;
  readonly value: Value | undefined;
  readonly last: boolean;
  readonly onChange: (value: Value) => void;
}

/** The choices of a setting: fixed ones from the manifest, or asked of the plugin. None: the person types. */
function useOptions(domain: string, plugin: string, account: string | undefined, field: PluginConfigField): readonly PluginOption[] {
  const { key, type, options: fixed } = field;
  const [asked, setAsked] = useState<readonly PluginOption[]>([]);
  const wanted = fixed === undefined && (type === "list" || type === "select");
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    ask(domain, "plugin/config_options", { plugin, account, key })
      .then(({ options }) => current && setAsked(options))
      // Not running, or no answer: typing still works.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [domain, plugin, account, key, wanted]);
  return fixed ?? asked;
}

function Setting({ domain, plugin, account, field, value, last, onChange }: SettingProps) {
  const options = useOptions(domain, plugin, account, field);
  const { label } = field;
  if (field.type === "switch") {
    return (
      <Field label={label} last={last}>
        <span className="flex flex-1 justify-end">
          <Switch checked={value === true} label={label} onChange={onChange} />
        </span>
      </Field>
    );
  }
  if (field.type === "list") return <ListSetting label={label} last={last} options={options} value={Array.isArray(value) ? value : []} onChange={onChange} />;
  const text = typeof value === "string" ? value : "";
  if (field.type === "select" && options.length > 0) {
    const name = (choice: string) => options.find((one) => one.value === choice)?.label ?? choice;
    return (
      <Field label={label} last={last}>
        <Select label={label} value={text} options={options.map((one) => one.value)} name={name} onChange={onChange} />
      </Field>
    );
  }
  return (
    <Field label={label} last={last}>
      <TextField label={label} value={text} onChange={onChange} />
    </Field>
  );
}

function ListSetting({ label, last, options, value, onChange }: { label: string; last: boolean; options: readonly PluginOption[]; value: readonly string[]; onChange: (value: string[]) => void }) {
  const t = useT();
  if (options.length === 0) {
    return (
      <Block label={label}>
        <TextArea label={label} rows={3} value={value.join("\n")} onChange={(text) => onChange(lines(text))} />
      </Block>
    );
  }
  // What was chosen and is no longer offered stays in the list, so it can be taken out.
  const known = [...options, ...value.filter((one) => !options.some((option) => option.value === one)).map((one) => ({ value: one, label: one }))];
  const chosen = known.filter((option) => value.includes(option.value));
  const toggle = (one: string) => onChange(value.includes(one) ? value.filter((other) => other !== one) : [...value, one]);
  return (
    <Field label={label} last={last}>
      <DropMenu
        label={label}
        className="flex h-field max-w-full min-w-0 items-center gap-tight rounded-item px-1 text-base text-text hover:bg-fill"
        trigger={
          <>
            <span className={`min-w-0 truncate ${chosen.length === 0 ? "text-text3" : ""}`}>
              {chosen.length === 0 ? t("plugins.none") : chosen.map((option) => option.label).join(t("plugins.comma"))}
            </span>
            <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
          </>
        }
        menu={known.map((option) => (
          <MenuItem key={option.value} checked={value.includes(option.value)} closeOnClick={false} onClick={() => toggle(option.value)}>
            {option.label}
          </MenuItem>
        ))}
      />
    </Field>
  );
}
