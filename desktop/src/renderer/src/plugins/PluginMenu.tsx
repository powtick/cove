import type { Plugin } from "@cove/backend/ops";
import { ChevronDown, Ellipsis, FolderSync, LogOut, Plus, Power, RotateCw, ScrollText, Settings, Trash2 } from "lucide-react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import type { Translate } from "../shared";
import { useConfirm } from "../ui/Confirm";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { type Account, ask, forAccount, ownerOf } from "./api";
import { eventButton, eventRow, Part } from "./Parts";
import { attempt, folderOf, upgradeFromFolder, usePluginPages } from "./store";
import { type Remedy, remedyLabel, troubleOf } from "./text";

const at = (plugin: Plugin) => `plugin:${plugin.id}`;
const start = (plugin: Plugin, work: () => Promise<unknown>) => runDetached("plugins.change", attempt(at(plugin), work));

export const setEnabled = (domain: string, plugin: Plugin, enabled: boolean) =>
  start(plugin, () => ask(domain, "plugin/update", { plugin: plugin.id, account: ownerOf(plugin), version: plugin.version, enabled }));

/** Does what a plugin's trouble asks for. */
export function applyRemedy(domain: string, plugin: Plugin, remedy: Remedy): void {
  if (remedy === "enable") setEnabled(domain, plugin, true);
  else if (remedy === "restart") start(plugin, () => ask(domain, "plugin/restart", { plugin: plugin.id, account: ownerOf(plugin) }));
  else usePluginPages.getState().ask({ kind: remedy, domain, id: plugin.id, owner: ownerOf(plugin) });
}

/** Asked once (states.md §6). What the plugin saved for itself stays, unless the person has it go too. */
function askRemove(t: Translate, domain: string, plugin: Plugin, account?: Account): void {
  const remove = (withData: boolean) =>
    start(plugin, async () => {
      if (account) {
        await ask(domain, "plugin/sign_out", { plugin: plugin.id, account: account.id, delete_data: withData });
        return;
      }
      await ask(domain, "plugin/remove", { plugin: plugin.id, ...(withData && { delete_data: true }) });
      const { page, show } = usePluginPages.getState();
      if (page?.kind === "plugin" && page.id === plugin.id) show(null);
    });
  start(plugin, async () => {
    const { has_data: hasData } = await ask(domain, "plugin/get", { plugin: plugin.id, account: account?.id });
    useConfirm.getState().open({
      title: t(account ? "plugins.removeAccountAsk" : "plugins.removeAsk", { name: account?.name ?? plugin.name }),
      body: account ? t(hasData ? "plugins.removeAccountKeep" : "plugins.removeAccountBody") : t(hasData ? "plugins.removeKeepsData" : "plugins.removeBody"),
      action: t(account ? "plugins.removeAccount" : "plugins.remove"),
      run: () => remove(false),
      ...(hasData && { otherLabel: t("plugins.removeWithData"), runOther: () => remove(true) }),
    });
  });
}

export function PluginMenu({ domain, plugin, out }: { domain: string; plugin: Plugin; out: boolean }) {
  const t = useT();
  const off = plugin.state === "disabled";
  return (
    <DropMenu
      label={t("detail.more")}
      align="end"
      disabled={out}
      className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
      trigger={<Icon icon={Ellipsis} />}
      menu={
        <>
          {!plugin.accounts && !off && (
            <MenuItem icon={RotateCw} onClick={() => applyRemedy(domain, plugin, "restart")}>
              {t("plugins.restart")}
            </MenuItem>
          )}
          <MenuItem icon={ScrollText} onClick={() => usePluginPages.getState().ask({ kind: "logs", domain, id: plugin.id })}>
            {t("plugins.logs")}
          </MenuItem>
          {folderOf(plugin.id) !== undefined && (
            <MenuItem icon={FolderSync} onClick={() => start(plugin, () => upgradeFromFolder(domain, plugin))}>
              {t("plugins.fromFolder")}
            </MenuItem>
          )}
          <MenuSeparator />
          {!plugin.accounts && (
            <MenuItem icon={Power} onClick={() => setEnabled(domain, plugin, off)}>
              {t(off ? "plugins.enable" : "plugins.disable")}
            </MenuItem>
          )}
          {!plugin.accounts && plugin.account && (
            <MenuItem icon={LogOut} onClick={() => start(plugin, () => ask(domain, "plugin/sign_out", { plugin: plugin.id }))}>
              {t("plugins.signOut")}
            </MenuItem>
          )}
          <MenuItem icon={Trash2} danger onClick={() => setTimeout(() => askRemove(t, domain, plugin), 0)}>
            {t("plugins.remove")}
          </MenuItem>
        </>
      }
    />
  );
}

type Props = { domain: string; plugin: Plugin; out: boolean };
export function Accounts({ domain, plugin, out }: Props) {
  const t = useT();
  const accounts = plugin.accounts ?? [];
  return (
    <Part title={t("plugins.accounts")} count={accounts.length}>
      {accounts.map((a) => (
        <AccountRow key={a.slot} domain={domain} plugin={forAccount(plugin, a)} account={a} out={out} />
      ))}
      <button
        type="button"
        disabled={out}
        className="-mx-1 flex min-h-option items-center gap-1 rounded-row px-1 text-base text-text hover:bg-fill"
        onClick={() => usePluginPages.getState().ask({ kind: "login", id: plugin.id, domain, before: accounts.map((a) => a.id) })}
      >
        <Icon icon={Plus} className="text-text2" />
        {t("plugins.addAccount")}
      </button>
    </Part>
  );
}
function AccountRow({ domain, plugin, account: a, out }: Props & { account: Account }) {
  const t = useT();
  const duplicate = a.problem === "duplicate_account";
  const issue = troubleOf(t, plugin, plugin.created_at);
  const remedy = issue?.remedy;
  const status = duplicate ? t("plugins.duplicate") : a.state === "login_expired" ? t("plugins.expiredAccount") : (issue?.text ?? t("plugins.signedIn"));
  return (
    <div data-account={a.id} className="-mx-1 flex min-h-option items-center gap-2 rounded-row px-1 hover:bg-fill">
      <span className="min-w-0 truncate text-base text-text" title={a.name}>
        {a.name}
      </span>
      <span className={issue && !issue.quiet ? "shrink-0 text-small text-err" : "shrink-0 text-small text-text2"}>{status}</span>
      <span className="flex-1" />
      {!duplicate && remedy && remedy !== "enable" && (
        <Button disabled={out} onClick={() => applyRemedy(domain, plugin, remedy)}>
          {remedyLabel(t, plugin, remedy)}
        </Button>
      )}
      {!duplicate && (
        <DropMenu
          label={t("detail.more")}
          align="end"
          disabled={out}
          className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
          trigger={<Icon icon={Ellipsis} />}
          menu={
            <>
              {plugin.has_settings && (
                <MenuItem icon={Settings} onClick={() => applyRemedy(domain, plugin, "settings")}>
                  {t("plugins.settings")}
                </MenuItem>
              )}
              <MenuItem icon={Power} onClick={() => setEnabled(domain, plugin, a.state === "disabled")}>
                {t(a.state === "disabled" ? "plugins.enable" : "plugins.disable")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={LogOut} danger onClick={() => setTimeout(() => askRemove(t, domain, plugin, a), 0)}>
                {t("plugins.removeAccount")}
              </MenuItem>
            </>
          }
        />
      )}
    </div>
  );
}
export function AccountPicker({
  plugin,
  value,
  choose,
  form = false,
  required = false,
  unavailable = false,
}: {
  plugin: Plugin;
  value: string | undefined;
  choose: (id?: string) => void;
  form?: boolean;
  required?: boolean;
  unavailable?: boolean;
}) {
  const t = useT();
  const rows = plugin.accounts?.filter((s) => s.problem !== "duplicate_account") ?? [];
  if (rows.length < 2 && !unavailable && !value) return null;
  const title = unavailable ? t("plugins.removedAccount") : (rows.find((a) => a.id === value)?.name ?? (required ? t("plugins.pickAccount") : t("eventsUI.all")));
  return (
    <div className={form ? eventRow : "flex min-h-option min-w-0 items-center gap-1 text-small text-text2"}>
      <span className="shrink-0">{t("plugins.account")}</span>
      <DropMenu
        label={t("plugins.account")}
        align={form ? "end" : "start"}
        className={form ? eventButton : "flex min-w-0 items-center gap-tight rounded-item px-1 text-text hover:bg-fill"}
        trigger={
          <>
            <span className="truncate">{title}</span>
            <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
          </>
        }
        menu={
          <>
            {!required && (
              <MenuItem checked={!value && !unavailable} onClick={() => choose()}>
                {t("eventsUI.all")}
              </MenuItem>
            )}
            {rows.map((a) => (
              <MenuItem key={a.slot} checked={a.id === value} onClick={() => choose(a.id)}>
                {a.name}
              </MenuItem>
            ))}
          </>
        }
      />
    </div>
  );
}
