import type { Plugin } from "@cove/backend/ops";
import { Ellipsis, FolderSync, LogOut, Power, RotateCw, ScrollText, Trash2, UserPlus } from "lucide-react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import type { Translate } from "../shared";
import { useConfirm } from "../ui/Confirm";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { ask } from "./api";
import { attempt, folderOf, offerFor, upgradeFromFolder, usePluginPages } from "./store";
import type { Remedy } from "./text";

const at = (plugin: Plugin) => `plugin:${plugin.id}`;
const start = (plugin: Plugin, work: () => Promise<unknown>) => runDetached("plugins.change", attempt(at(plugin), work));

export const setEnabled = (domain: string, plugin: Plugin, enabled: boolean) => start(plugin, () => ask(domain, "plugin/update", { plugin: plugin.id, version: plugin.version, enabled }));

/** Does what a plugin's trouble asks for. */
export function applyRemedy(domain: string, plugin: Plugin, remedy: Remedy): void {
  if (remedy === "enable") setEnabled(domain, plugin, true);
  else if (remedy === "restart") start(plugin, () => ask(domain, "plugin/restart", { plugin: plugin.id }));
  else usePluginPages.getState().ask({ kind: remedy, domain, id: plugin.id });
}

/** Asked once (states.md §6). What the plugin saved for itself stays, unless the person has it go too. */
function askRemove(t: Translate, domain: string, plugin: Plugin): void {
  const remove = (withData: boolean) =>
    start(plugin, async () => {
      await ask(domain, "plugin/remove", { plugin: plugin.id, ...(withData && { delete_data: true }) });
      const { page, show } = usePluginPages.getState();
      if (page?.kind === "plugin" && page.id === plugin.id) show(null);
    });
  start(plugin, async () => {
    const { has_data: hasData } = await ask(domain, "plugin/get", { plugin: plugin.id });
    useConfirm.getState().open({
      title: t("plugins.removeAsk", { name: plugin.name }),
      body: t(hasData ? "plugins.removeKeepsData" : "plugins.removeBody"),
      action: t("plugins.remove"),
      run: () => remove(false),
      ...(hasData && { otherLabel: t("plugins.removeWithData"), runOther: () => remove(true) }),
    });
  });
}

/** Another account of the same service is another installed plugin, from the same source. */
function addAccount(domain: string, plugin: Plugin): void {
  const offered = offerFor(domain, plugin);
  if (offered) usePluginPages.getState().ask({ kind: "install", account: true, offered });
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
          {!off && (
            <MenuItem icon={RotateCw} onClick={() => applyRemedy(domain, plugin, "restart")}>
              {t("plugins.restart")}
            </MenuItem>
          )}
          <MenuItem icon={ScrollText} onClick={() => usePluginPages.getState().ask({ kind: "logs", domain, id: plugin.id })}>
            {t("plugins.logs")}
          </MenuItem>
          {plugin.has_login && plugin.library !== undefined && (
            <MenuItem icon={UserPlus} onClick={() => addAccount(domain, plugin)}>
              {t("plugins.addAccount")}
            </MenuItem>
          )}
          {folderOf(plugin.id) !== undefined && (
            <MenuItem icon={FolderSync} onClick={() => start(plugin, () => upgradeFromFolder(domain, plugin))}>
              {t("plugins.fromFolder")}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem icon={Power} onClick={() => setEnabled(domain, plugin, off)}>
            {t(off ? "plugins.enable" : "plugins.disable")}
          </MenuItem>
          {plugin.account && (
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
