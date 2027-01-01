import type { Plugin, PluginLibrary } from "@cove/backend/ops";
import { ChevronDown, Ellipsis, ExternalLink, Folder, Link, Plus, RefreshCw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { PageBar } from "../nav/PageBar";
import { useStore } from "../store";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button, ResultDot } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { ask, usePluginDomains, usePlugins, useReady } from "./api";
import { PluginDialogs } from "./Dialogs";
import { PluginIcon, RowFailure } from "./Parts";
import { applyRemedy, PluginMenu } from "./PluginMenu";
import { PluginPage } from "./PluginPage";
import { addFolder, attempt, loadLibraries, type OpenPage, offeredBy, rowOf, startUpgrade, usePluginPages } from "./store";
import { remedyLabel, troubleOf } from "./text";

/** A library read longer ago than this is read again when the page opens. */
const RECHECK_MS = 10 * 60_000;
const NO_LIBRARIES: readonly PluginLibrary[] = [];
const MENU_BUTTON = "flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text";

/**
 * The plugins module (modules §6): every domain's plugins in two columns, then what its libraries still offer, a section
 * each. A plugin opens its own page. No sidebar: the page starts right of the rail.
 */
export function PluginsMain() {
  const page = usePluginPages((s) => s.page);
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-canvas" data-module="plugins">
      {page ? <PluginPage key={page.kind === "plugin" ? page.id : page.offer.path} page={page} /> : <PluginsHome />}
      <PluginDialogs />
    </main>
  );
}

/** The list comes back as it was left, with the keyboard on the row whose page was open. */
function useLeft() {
  const view = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = view.current;
    if (!node) return;
    const { top, row } = usePluginPages.getState().left;
    node.scrollTop = top;
    const opened = row !== undefined && node.querySelector<HTMLElement>(`[data-plugin-row="${CSS.escape(row)}"] > button`);
    if (opened && document.activeElement === document.body) {
      opened.focus({ preventScroll: true });
      opened.scrollIntoView({ block: "nearest" });
    }
    return () => usePluginPages.setState({ left: { top: node.scrollTop } });
  }, []);
  return view;
}

function PluginsHome() {
  const t = useT();
  const domains = usePluginDomains();
  const [only] = domains;
  const single = domains.length === 1 && only;
  const view = useLeft();
  return (
    <>
      <PageBar />
      <div ref={view} className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <div className="mx-auto flex max-w-gallery flex-col gap-3">
          <header className="flex min-h-heading items-center gap-1 px-1">
            <h1 className="m-0 min-w-0 flex-1 truncate text-h1 text-text">{t("plugins.title")}</h1>
            {single && <AddMenu domain={single.id} out={single.hub !== undefined} />}
          </header>
          {domains.map((domain) => (
            <DomainPlugins key={domain.id} domain={domain.id} out={domain.hub !== undefined} name={single ? null : domain.name} />
          ))}
        </div>
      </div>
    </>
  );
}

/** One domain: its name and Add when there are several, its plugins, its libraries. */
function DomainPlugins({ domain, name, out }: { domain: string; name: string | null; out: boolean }) {
  const t = useT();
  const plugins = usePlugins(domain);
  const libraries = usePluginPages((s) => s.libraries[domain]) ?? NO_LIBRARIES;
  useLibraries(domain);
  const kinds = new Set(plugins.map((plugin) => plugin.kind));
  // A repository that is one plugin is no library to browse: once installed it has nothing more to offer.
  const offering = libraries.map((library) => ({ library, offers: library.offers.filter((offer) => !kinds.has(offer.manifest.id)) })).filter((one) => one.offers.length > 0);
  return (
    <section aria-label={name ?? t("plugins.title")} className="flex flex-col gap-1" data-plugin-domain={domain}>
      {name !== null && (
        <header className="flex min-h-heading items-center gap-1 px-1">
          <h2 className="m-0 min-w-0 truncate text-h3 text-text">{name}</h2>
          {out && <OutOfReach />}
          <span className="flex-1" />
          <AddMenu domain={domain} out={out} />
        </header>
      )}
      {name === null && out && <OutOfReach />}
      <RowFailure at={`domain:${domain}`} fallback="plugins.errors.add" />
      {plugins.length > 0 && (
        <PluginGrid label={t("plugins.installed")}>
          {plugins.map((plugin) => (
            <InstalledRow key={plugin.id} domain={domain} plugin={plugin} out={out} />
          ))}
        </PluginGrid>
      )}
      {offering.map(({ library, offers }) => (
        <section key={library.id} aria-label={library.name} className="flex flex-col">
          <LibraryHead domain={domain} library={library} out={out} />
          <PluginGrid label={library.name}>
            {offers.map((offer) => {
              const offered = offeredBy(domain, library, offer);
              return (
                <Row key={offer.path} page={{ kind: "offer", ...offered }} icon={offer.icon} name={offer.manifest.name} text={offer.manifest.description}>
                  <IconButton icon={Plus} disabled={out} label={t("plugins.installNamed", { name: offer.manifest.name })} onClick={() => usePluginPages.getState().ask({ kind: "install", offered })} />
                </Row>
              );
            })}
          </PluginGrid>
        </section>
      ))}
      {plugins.length === 0 && offering.length === 0 && !out && <p className="m-0 px-1 text-base text-text3">{t("plugins.empty")}</p>}
    </section>
  );
}

function OutOfReach() {
  const t = useT();
  return (
    <span className="flex shrink-0 items-center gap-tight px-1 text-small text-text2">
      <ResultDot result="offline" />
      {t("devices.unreachable")}
    </span>
  );
}

/** Reads a domain's libraries when the page opens and its hub is there, and again those not looked at for a while. */
function useLibraries(domain: string): void {
  const ready = useReady(domain);
  useEffect(() => {
    if (!ready) return;
    const load = async () => {
      await loadLibraries(domain);
      const old = (usePluginPages.getState().libraries[domain] ?? []).filter((library) => Date.now() - Date.parse(library.checked_at) > RECHECK_MS);
      if (old.length === 0) return;
      // A repository out of reach just now only means no news of updates.
      await Promise.allSettled(old.map((library) => ask(domain, "plugin/library_refresh", { library: library.id })));
      await loadLibraries(domain);
    };
    runDetached("plugins.libraries", load());
  }, [domain, ready]);
}

/** A repository or a folder: both can be a library or one plugin. */
function AddMenu({ domain, out }: { domain: string; out: boolean }) {
  const t = useT();
  return (
    <DropMenu
      label={t("plugins.add")}
      align="end"
      disabled={out}
      className="flex h-button shrink-0 items-center gap-tight rounded-item bg-fill2 px-2 text-small text-text hover:bg-sel disabled:opacity-40"
      trigger={
        <>
          {t("plugins.add")}
          <Icon icon={ChevronDown} className="size-icon-sm" />
        </>
      }
      menu={
        <>
          <MenuItem icon={Link} onClick={() => usePluginPages.getState().ask({ kind: "repository", domain })}>
            {t("plugins.repository")}
          </MenuItem>
          <MenuItem
            icon={Folder}
            onClick={() =>
              runDetached(
                "plugins.folder",
                attempt(`domain:${domain}`, () => addFolder(domain)),
              )
            }
          >
            {t("plugins.folder")}
          </MenuItem>
        </>
      }
    />
  );
}

function LibraryHead({ domain, library, out }: { domain: string; library: PluginLibrary; out: boolean }) {
  const t = useT();
  const at = `library:${library.id}`;
  const change = (op: "plugin/library_refresh" | "plugin/library_remove") =>
    runDetached(
      "plugins.library",
      attempt(at, async () => {
        await ask(domain, op, { library: library.id });
        await loadLibraries(domain);
      }),
    );
  return (
    <>
      <header className="group/head flex min-h-heading items-center gap-tight px-1">
        <h3 className="m-0 min-w-0 truncate text-small font-semibold text-text2">{library.name}</h3>
        <span className="opacity-0 group-has-focus-visible/head:opacity-100 group-hover/head:opacity-100 has-data-popup-open:opacity-100">
          <DropMenu
            label={t("detail.more")}
            className={MENU_BUTTON}
            trigger={<Icon icon={Ellipsis} />}
            menu={
              <>
                <MenuItem icon={RefreshCw} disabled={out} onClick={() => change("plugin/library_refresh")}>
                  {t("plugins.checkUpdates")}
                </MenuItem>
                <MenuItem icon={ExternalLink} onClick={() => window.open(library.url, "_blank", "noreferrer")}>
                  {t("plugins.openRepository")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem icon={Trash2} danger disabled={out} onClick={() => change("plugin/library_remove")}>
                  {t("plugins.removeLibrary")}
                </MenuItem>
              </>
            }
          />
        </span>
      </header>
      <RowFailure at={at} fallback="plugins.errors.library" />
    </>
  );
}

function PluginGrid({ label, children }: { label: string; children: ReactNode }) {
  const narrow = useStore((s) => s.tier === "narrow");
  return (
    <ul aria-label={label} className={`m-0 grid list-none gap-x-3 gap-y-tight p-0 ${narrow ? "grid-cols-1" : "grid-cols-2"}`}>
      {children}
    </ul>
  );
}

/** One plugin: its picture, its name, a line under it, and at most one action. The row itself opens its page. */
function Row(props: { page: OpenPage; icon: string | undefined; name: string; text: string; wrong?: boolean; faded?: boolean; below?: ReactNode; children?: ReactNode }) {
  const { page, icon, name, text, wrong = false, faded = false, below, children } = props;
  return (
    <li className="flex min-w-0 flex-col">
      <div data-plugin-row={rowOf(page)} className="group/row relative flex min-h-group items-center gap-1 rounded-card px-1 py-1 hover:bg-fill">
        <button
          type="button"
          aria-label={name}
          onClick={() => usePluginPages.getState().show(page)}
          className="absolute inset-0 rounded-card outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
        />
        <span className={`pointer-events-none flex min-w-0 flex-1 items-center gap-1 ${faded ? "faded" : ""}`}>
          <PluginIcon domain={page.domain} icon={icon} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-base text-text">{name}</span>
            <span className={`truncate text-small ${wrong ? "text-err" : "text-text2"}`}>{text}</span>
          </span>
        </span>
        <span className="relative flex shrink-0 items-center">{children}</span>
      </div>
      {below}
    </li>
  );
}

function useAccountSummary(accounts: Plugin["accounts"]) {
  const t = useT();
  const expired = accounts?.filter((s) => s.state === "login_expired").length ?? 0;
  const failed = accounts?.filter((s) => s.state === "failed").length ?? 0;
  const single = accounts?.[0];
  const summary =
    accounts && accounts.length > 1
      ? expired || failed
        ? t(failed ? "plugins.problemCount" : "plugins.expiredCount", { n: accounts.length, bad: expired + failed })
        : t("plugins.accountCount", { n: accounts.length })
      : single
        ? [single.name, expired ? t("plugins.expiredAccount") : failed ? t("plugins.state.failed") : null].filter(Boolean).join(t("plugins.comma"))
        : undefined;
  return { summary, wrong: !!expired || !!failed };
}
function InstalledRow({ domain, plugin, out }: { domain: string; plugin: Plugin; out: boolean }) {
  const t = useT();
  const now = useStore((s) => s.snap.now);
  const at = `plugin:${plugin.id}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  const accounts = plugin.accounts;
  const { summary, wrong } = useAccountSummary(accounts);
  const trouble = accounts?.length ? null : troubleOf(t, plugin, now);
  const remedy = accounts ? undefined : trouble?.remedy;
  const action = remedy
    ? { label: remedyLabel(t, plugin, remedy), run: () => applyRemedy(domain, plugin, remedy) }
    : plugin.update
      ? {
          label: t(busy ? "plugins.updating" : "plugins.update"),
          run: () =>
            runDetached(
              "plugins.upgrade",
              attempt(at, () => startUpgrade(domain, plugin)),
            ),
        }
      : null;
  return (
    <Row
      page={{ kind: "plugin", domain, id: plugin.id }}
      icon={plugin.icon}
      name={plugin.name}
      text={summary ?? trouble?.text ?? (accounts ? t("plugins.state.needs_login") : plugin.account?.name) ?? plugin.description}
      wrong={wrong || (trouble !== null && !trouble.quiet)}
      faded={out || (accounts?.length ? accounts.every((a) => a.state === "disabled") : plugin.state === "disabled")}
      below={<RowFailure at={at} />}
    >
      {action ? (
        <Button disabled={out || busy} onClick={action.run}>
          {action.label}
        </Button>
      ) : (
        <span className="opacity-0 group-has-focus-visible/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100">
          <PluginMenu domain={domain} plugin={plugin} out={out} />
        </span>
      )}
    </Row>
  );
}
