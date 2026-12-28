import { Check, ChevronDown, Folder, X } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { useT } from "../i18n";
import { StatusMark } from "../marks/AgentMark";
import { DomainMark } from "../marks/DomainMark";
import { useShownDomains } from "../nav/scope";
import { useRepos } from "../rows";
import { callOf } from "../shared";
import { useStore } from "../store";
import { DropMenu, type MenuActions, MenuGroup, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { MenuFilter } from "../ui/MenuFilter";

/** From how many repositories on the menu shows its search field at once. */
const MANY = 9;

/**
 * Which repository the session list is about (components §3): all of them, or one. Its menu has them by device, the
 * ones with sessions first; one with a session that waits for the user or failed has its dot, and so has the button
 * while that is in a repository the list leaves out. With a single repository a hairline takes its place, so New Session
 * does not read as one of the rows that scroll under it.
 */
export function RepoFilter() {
  const t = useT();
  const domains = useShownDomains();
  const devices = useRepos();
  const picked = useStore((s) => s.repo);
  const { setRepo } = useStore.getState();
  const menu = useRef<MenuActions | null>(null);
  const all = devices.flatMap(({ device, repos }) => repos.map((repo) => ({ ...repo, device })));
  const only = all.find((repo) => repo.key === picked);
  const gone = picked !== null && !only;
  useEffect(() => {
    if (gone) setRepo(null);
  }, [gone, setRepo]);
  const placeOf = useCallback(
    (device: (typeof all)[number]["device"]) => (domains.length > 1 ? t("a11y.place", { domain: device.domain.name, machine: device.machine.name }) : device.machine.name),
    [domains.length, t],
  );
  const find = (query: string) => {
    const words = query.trim().toLowerCase();
    return all.filter((repo) => `${repo.name} ${placeOf(repo.device)}`.toLowerCase().includes(words));
  };
  if (all.length < 2) return <hr data-tree-rule className="mx-2 mb-1 h-px shrink-0 border-0 bg-hair" />;
  const elsewhere = only ? callOf(all.flatMap((repo) => (repo.key !== only.key && repo.call ? [repo.call] : []))) : null;
  const name = only?.name ?? t("sidebar.allRepos");
  const dot = (call: (typeof all)[number]["call"]) => call && <StatusMark attention={call.attention} />;
  const pick = (key: string | null) => {
    setRepo(key);
    menu.current?.close();
  };
  return (
    <div className="repo-filter" data-repo-filter={picked ?? "all"}>
      <DropMenu
        label={t("nav.labelWith", { name: t("sidebar.repo"), state: elsewhere ? t("nav.labelWith", { name, state: t(`state.${elsewhere.attention}`) }) : name })}
        className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-row px-2 text-left"
        actions={menu}
        trigger={
          <>
            <span className={`min-w-0 flex-1 truncate ${only ? "font-medium text-text" : "text-text2"}`}>{name}</span>
            {dot(elsewhere)}
            <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
          </>
        }
        menu={
          <MenuFilter
            always={all.length >= MANY}
            find={find}
            keyOf={(repo) => repo.key}
            onPick={(repo) => pick(repo.key)}
            row={(repo) => (
              <>
                <Icon icon={Folder} className="shrink-0 text-text3" />
                <span className="truncate">{repo.name}</span>
                <span className="flex-1" />
                <span className="max-w-label shrink-0 truncate pl-2 text-text3">{placeOf(repo.device)}</span>
                {dot(repo.call)}
                {repo.key === picked && <Icon icon={Check} className="shrink-0 text-text2" />}
              </>
            )}
          >
            {() => (
              <>
                <MenuItem icon={Folder} checked={!only} onClick={() => setRepo(null)}>
                  {t("sidebar.allRepos")}
                </MenuItem>
                <MenuSeparator />
                {devices.map(({ device, repos }) => (
                  <MenuGroup key={device.key} label={placeOf(device)} mark={domains.length > 1 && <DomainMark domain={device.domain} className="size-mark" />}>
                    {repos.map((repo) => (
                      <MenuItem key={repo.key} icon={Folder} end={dot(repo.call)} checked={repo.key === picked} onClick={() => setRepo(repo.key)}>
                        {repo.name}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                ))}
              </>
            )}
          </MenuFilter>
        }
      />
      {only && (
        <button
          type="button"
          aria-label={t("sidebar.allRepos")}
          title={t("sidebar.allRepos")}
          onClick={() => setRepo(null)}
          className="flex size-hit shrink-0 items-center justify-center rounded-item text-text3 outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          <Icon icon={X} className="size-icon-sm" />
        </button>
      )}
    </div>
  );
}
