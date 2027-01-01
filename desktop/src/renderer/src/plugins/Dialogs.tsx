import { PluginKey } from "@cove/backend/ops";
import { useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { Button, Field, FormFoot, FormHead, TextField } from "../ui/Form";
import { Modal } from "../ui/Modal";
import { ask, forAccount, useListed, usePluginDomains, usePlugins } from "./api";
import { LoginBody } from "./LoginDialog";
import { Permissions, PluginIcon, RowFailure } from "./Parts";
import { SettingsBody } from "./SettingsDialog";
import { addRepository, attempt, install, type Offered, type PluginDialog, startUpgrade, upgrade, usePluginPages } from "./store";

/** What a repository's address looks like (states.md §4). */
const EXAMPLE = "https://github.com/you/my-plugins";

const close = () => usePluginPages.getState().ask(null);

function useDialogPlugin(dialog: PluginDialog | null) {
  const plugins = usePlugins(dialog && "domain" in dialog ? dialog.domain : "");
  const root = dialog && "id" in dialog ? plugins.find((one) => one.id === dialog.id) : undefined;
  const owner = dialog && "owner" in dialog ? dialog.owner : undefined;
  const before = dialog && "before" in dialog ? dialog.before : undefined;
  const account = root?.accounts?.find((a) => (before ? !before.includes(a.id) : a.id === owner));
  const plugin = root && (account ? forAccount(root, account) : owner ? undefined : before ? { ...root, login: root.adding, account: undefined } : root);
  return { plugin, before };
}

/** The plugin pages' one dialog at a time (states.md §5). */
export function PluginDialogs() {
  const t = useT();
  const dialog = usePluginPages((s) => s.dialog);
  const { plugin, before } = useDialogPlugin(dialog);
  // Keep what a closing dialog showed until it has faded out.
  const [shown, setShown] = useState<PluginDialog | null>(null);
  if (dialog && dialog !== shown) setShown(dialog);
  const listed = useListed(dialog && "domain" in dialog ? dialog.domain : "");
  const gone = shown && "id" in shown && dialog === shown && !plugin && listed;
  useEffect(() => {
    if (gone) close();
  }, [gone]);
  return (
    <Modal open={dialog !== null} onClose={close} label={t(dialog ? `plugins.dialog.${dialog.kind}` : "plugins.title")} className="h-fit max-h-full w-dialog-browse max-w-full">
      {dialog?.kind === "repository" && <Repository domain={dialog.domain} />}
      {dialog?.kind === "choose" && <Choose offers={dialog.offers} />}
      {dialog?.kind === "install" && <Install offered={dialog.offered} />}
      {dialog?.kind === "login" && plugin && <LoginBody add={!!before} key={plugin.id} domain={dialog.domain} plugin={plugin} onClose={close} />}
      {dialog?.kind === "settings" && plugin && <SettingsBody key={plugin.id} domain={dialog.domain} plugin={plugin} onClose={close} />}
      {dialog?.kind === "update" && plugin && <Update dialog={dialog} name={plugin.name} />}
      {dialog?.kind === "logs" && plugin && <Logs domain={dialog.domain} id={plugin.id} />}
    </Modal>
  );
}

function Repository({ domain }: { domain: string }) {
  const t = useT();
  const at = `repository:${domain}`;
  const [url, setUrl] = useState("");
  const busy = usePluginPages((s) => s.busy[at] === true);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const ready = url.trim() !== "" && !busy;
  const add = () =>
    ready &&
    runDetached(
      "plugins.repository",
      attempt(at, () => addRepository(domain, url.trim())),
    );
  return (
    <div className="form-fields p-2" data-form="repository">
      <FormHead title={t("plugins.repository")} />
      <div className="col-span-2 flex flex-col gap-1">
        <div className="flex">
          <TextField
            ref={field}
            label={t("plugins.address")}
            value={url}
            // design-lint: allow H13 (what an address looks like, states.md §4)
            placeholder={EXAMPLE}
            disabled={busy}
            onChange={setUrl}
            onEnter={add}
          />
        </div>
        <RowFailure at={at} fallback="plugins.errors.add" />
      </div>
      <FormFoot ready={ready} submit={t(busy ? "plugins.reading" : "plugins.add")} onClose={close} onDone={add} />
    </div>
  );
}

/** A folder with several plugins: each opens its page. */
function Choose({ offers }: { offers: readonly Offered[] }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1 p-2">
      <FormHead title={t("plugins.choose")} />
      <ul className="m-0 flex list-none flex-col p-0">
        {offers.map((offered) => (
          <li key={offered.offer.path}>
            <button
              type="button"
              onClick={() => usePluginPages.getState().show({ kind: "offer", ...offered })}
              className="flex min-h-group w-full items-center gap-1 rounded-row px-1 text-left outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
            >
              <PluginIcon domain={offered.domain} icon={offered.offer.icon} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-base text-text">{offered.offer.manifest.name}</span>
                <span className="truncate text-small text-text2">{offered.offer.manifest.description}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex justify-end pt-1">
        <Button tone="ghost" onClick={close}>
          {t("tasks.cancel")}
        </Button>
      </div>
    </div>
  );
}

/**
 * What the plugin may do, then Install. With one like it installed already, the same version is that one's update, or
 * a different plugin with the same name.
 */
function Install({ offered }: { offered: Offered }) {
  const t = useT();
  const { domain, offer } = offered;
  const { manifest } = offer;
  const domains = usePluginDomains();
  const domainName = domains.length > 1 ? domains.find((one) => one.id === domain)?.name : undefined;
  const all = usePlugins(domain);
  const same = all.filter((one) => one.kind === manifest.id);
  const [only] = same;
  const taken = new Set(all.map((one) => one.key));
  const [key, setKey] = useState(() => freeKey(manifest.id, taken));
  const at = `install:${domain}:${manifest.id}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  const run = (work: () => Promise<unknown>) => runDetached("plugins.install", attempt(at, work));
  const nameError = !PluginKey.safeParse(key).success ? t("plugins.errors.short_name") : taken.has(key) ? t("plugins.errors.name_taken") : null;
  const title = domainName === undefined ? t("plugins.installNamed", { name: manifest.name }) : t("plugins.installNamedIn", { name: manifest.name, domain: domainName });
  return (
    <div className="flex flex-col gap-2 p-2" data-form="install">
      <div className="flex items-center gap-1">
        <PluginIcon domain={domain} icon={offer.icon} />
        <h2 className="m-0 min-w-0 truncate text-h3 text-text">{title}</h2>
      </div>
      {same.length === 0 ? (
        <Permissions hosts={manifest.hosts} tools={manifest.tools.length > 0} />
      ) : (
        <div className="form-fields">
          <Field last label={t("plugins.shortName")} error={nameError}>
            <TextField mono label={t("plugins.shortName")} value={key} invalid={nameError !== null} disabled={busy} onChange={setKey} />
          </Field>
        </div>
      )}
      <RowFailure at={at} fallback="plugins.errors.install" />
      <div className="flex justify-end gap-1">
        <Button tone="ghost" onClick={close}>
          {t("tasks.cancel")}
        </Button>
        {only && same.length === 1 && (
          <Button
            disabled={busy}
            onClick={() => {
              usePluginPages.getState().show({ kind: "plugin", domain, id: only.id });
              // Told on the page that is open now.
              runDetached(
                "plugins.upgrade",
                attempt(`plugin:${only.id}`, () => startUpgrade(domain, only, offered)),
              );
            }}
          >
            {t("plugins.updateExisting")}
          </Button>
        )}
        <Button tone="primary" disabled={busy || (same.length > 0 && nameError !== null)} onClick={() => run(() => install(offered, same.length > 0 ? key : undefined))}>
          {t(busy ? "plugins.installing" : "plugins.install")}
        </Button>
      </div>
    </div>
  );
}

/** What the new version asks for that the installed one did not, before it runs. */
function Update({ dialog, name }: { dialog: Extract<PluginDialog, { kind: "update" }>; name: string }) {
  const t = useT();
  const { domain, id, version, added, offered } = dialog;
  const at = `update:${id}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  const start = async () => {
    if (await attempt(at, () => upgrade(domain, id, offered))) close();
  };
  return (
    <div className="flex flex-col gap-2 p-2" data-form="update">
      <h2 className="m-0 truncate text-h3 text-text">{t("plugins.updateNamed", { name, version })}</h2>
      <dl className="props m-0 gap-x-2 gap-y-1 text-base">
        {(["hosts", "events", "tools", "settings"] as const).map(
          (kind) =>
            added[kind].length > 0 && (
              <div key={kind} className="contents">
                <dt className="text-text2">{t(`plugins.added.${kind}`)}</dt>
                <dd className="m-0 min-w-0 text-text wrap-anywhere">{added[kind].join(t("plugins.comma"))}</dd>
              </div>
            ),
        )}
      </dl>
      <RowFailure at={at} fallback="plugins.errors.update" />
      <div className="flex justify-end gap-1">
        <Button tone="ghost" onClick={close}>
          {t("tasks.cancel")}
        </Button>
        <Button tone="primary" disabled={busy} onClick={() => runDetached("plugins.upgrade", start())}>
          {t(busy ? "plugins.updating" : "plugins.update")}
        </Button>
      </div>
    </div>
  );
}

/** `github-2` when `github` is taken: a short name that is free. */
function freeKey(id: string, taken: ReadonlySet<string>): string {
  for (let n = 2; ; n++) {
    const end = `-${n}`;
    const key = id.slice(0, (PluginKey.maxLength ?? id.length) - end.length) + end;
    if (!taken.has(key)) return key;
  }
}

/** What the plugin wrote since the hub started. */
function Logs({ domain, id }: { domain: string; id: string }) {
  const t = useT();
  const when = useWhen();
  const at = `logs:${id}`;
  const [lines, setLines] = useState<readonly { at: string; account?: string | undefined; text: string }[]>();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    runDetached(
      "plugins.logs",
      attempt(at, async () => setLines((await ask(domain, "plugin/logs", { plugin: id })).lines)),
    );
  }, [at, domain, id]);
  // The latest is at the end, and that is what one looks for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the lines are there.
  useEffect(() => end.current?.scrollIntoView(), [lines]);
  return (
    <div className="flex min-h-0 flex-col gap-1 p-2">
      <FormHead title={t("plugins.logs")} />
      <RowFailure at={at} fallback="plugins.errors.logs" />
      {lines?.length === 0 && <p className="m-0 text-base text-text3">{t("plugins.noLogs")}</p>}
      {lines && lines.length > 0 && (
        <div className="max-h-dialog-browse-h overflow-auto rounded-row bg-fill px-2 py-1 font-mono text-code text-text select-text">
          {lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines have no id and never change their order.
            <div key={i} className="flex gap-2">
              <time dateTime={line.at} className="shrink-0 text-text3">
                {when(line.at)}
              </time>
              {line.account && (
                <span className="w-source shrink-0 truncate text-text2" title={line.account}>
                  {line.account}
                </span>
              )}
              <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{line.text}</span>
            </div>
          ))}
          <div ref={end} />
        </div>
      )}
      <div className="flex justify-end pt-1">
        <Button tone="primary" onClick={close}>
          {t("plugins.done")}
        </Button>
      </div>
    </div>
  );
}
