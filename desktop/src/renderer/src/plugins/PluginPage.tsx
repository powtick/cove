import type { OpResult, Plugin } from "@cove/backend/ops";
import { ChevronRight, ExternalLink, Settings } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { Loading } from "../detail/Loading";
import { useT } from "../i18n";
import { PageBar } from "../nav/PageBar";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { ask, useListed, usePluginDomains, usePlugins, useReady } from "./api";
import { EventTypes } from "./Events";
import { Part, Permissions, PluginIcon, RowFailure } from "./Parts";
import { Accounts, applyRemedy, PluginMenu } from "./PluginMenu";
import { attempt, folderOf, install, leaveAt, type Offered, type OpenPage, startUpgrade, usePluginPages } from "./store";
import { Tools } from "./Tools";
import { remedyLabel, troubleOf } from "./text";

/** A plugin's own page: an installed one, or one that can be installed. One column, no tabs (modules §6). */
export function PluginPage({ page }: { page: OpenPage }) {
  return page.kind === "plugin" ? <Installed domain={page.domain} id={page.id} /> : <Offer offered={page} />;
}

function Page({ name, children }: { name: string; children: ReactNode }) {
  const t = useT();
  const narrow = useStore((s) => s.tier === "narrow");
  const home = () => usePluginPages.getState().show(null);
  // Back from another module it is where it was.
  const view = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = view.current;
    if (!node) return;
    const { page, place } = usePluginPages.getState();
    node.scrollTop = place.top;
    return () => {
      if (usePluginPages.getState().page === page) leaveAt({ top: node.scrollTop });
    };
  }, []);
  return (
    <>
      <PageBar back={narrow ? home : undefined}>
        {!narrow && (
          <nav aria-label={t("plugins.title")} className="flex min-w-0 items-center gap-tight text-base">
            <button
              type="button"
              onClick={home}
              className="no-drag shrink-0 rounded-item px-1 text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
            >
              {t("plugins.title")}
            </button>
            <Icon icon={ChevronRight} className="size-icon-sm shrink-0 text-text3" />
            <span className="truncate px-1 text-text">{name}</span>
          </nav>
        )}
      </PageBar>
      <div ref={view} className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <div className="mx-auto flex max-w-content flex-col gap-3">{children}</div>
      </div>
    </>
  );
}

function Head({ domain, icon, name, text, children }: { domain: string; icon: string | undefined; name: string; text: string; children: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-2 pt-1">
      <PluginIcon large domain={domain} icon={icon} />
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="m-0 truncate text-h1 text-text">{name}</h1>
        {text && <p className="m-0 truncate text-small text-text2">{text}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </header>
  );
}

/** The domain's name, only where there is more than one to tell apart. */
function useDomainName(domain: string): string | undefined {
  const domains = usePluginDomains();
  return domains.length > 1 ? domains.find((one) => one.id === domain)?.name : undefined;
}

type Detail = OpResult<"plugin/get">;

/**
 * Where it came from: its library's repository, or the folder on this computer. Unknown for one whose library was
 * removed and for one from a folder on another computer.
 */
function useSource(domain: string, plugin: Plugin | undefined): ReactNode {
  const library = usePluginPages((s) => s.libraries[domain]?.find((one) => one.id === plugin?.library));
  if (library) return <RepositoryLink name={library.name} url={library.url} />;
  const folder = plugin && !plugin.library && folderOf(plugin.id);
  return folder ? <span className="wrap-anywhere select-text">{folder}</span> : undefined;
}

/** What only its own page needs of a plugin, read again when the plugin changed. */
function useDetail(domain: string, plugin: Plugin | undefined): Detail | undefined {
  const [detail, setDetail] = useState(() => usePluginPages.getState().place.detail);
  const ready = useReady(domain);
  const id = plugin?.id;
  const version = plugin && `${plugin.version}:${plugin.installed_version}`;
  useEffect(() => {
    if (!ready || id === undefined || version === undefined) return;
    let current = true;
    runDetached(
      "plugins.detail",
      ask(domain, "plugin/get", { plugin: id }).then((detail) => {
        if (!current) return;
        setDetail(detail);
        leaveAt({ detail });
      }),
    );
    return () => {
      current = false;
    };
  }, [domain, ready, id, version]);
  return detail;
}

function Installed({ domain, id }: { domain: string; id: string }) {
  const t = useT();
  const plugin = usePlugins(domain).find((one) => one.id === id);
  const detail = useDetail(domain, plugin);
  const domainName = useDomainName(domain);
  const out = useStore((s) => s.snap.domains.find((one) => one.id === domain)?.hub !== undefined);
  const listed = useListed(domain);
  const source = useSource(domain, plugin);
  // Removed, here or on another client: there is nothing left to show. A list that is being read again says nothing yet.
  const gone = !plugin && listed;
  useEffect(() => {
    if (gone) usePluginPages.getState().show(null);
  }, [gone]);
  if (!plugin) return null;
  return (
    <Page name={plugin.name}>
      <Head domain={domain} icon={plugin.icon} name={plugin.name} text={[domainName, !plugin.accounts && plugin.account?.name].filter(Boolean).join(" · ")}>
        <PluginMenu domain={domain} plugin={plugin} out={out} />
        {!plugin.accounts && plugin.has_settings && (
          <Button icon={Settings} disabled={out} onClick={() => usePluginPages.getState().ask({ kind: "settings", domain, id })}>
            {t("plugins.settings")}
          </Button>
        )}
        {plugin.update !== undefined && <Upgrade domain={domain} plugin={plugin} version={plugin.update} out={out} />}
      </Head>
      <RowFailure at={`plugin:${id}`} />
      {(!plugin.accounts || (!plugin.accounts.length && plugin.state === "failed")) && <TroubleBar domain={domain} plugin={plugin} out={out} />}
      <p className="m-0 text-base text-text">{plugin.description}</p>
      {plugin.accounts && <Accounts domain={domain} plugin={plugin} out={out} />}
      {detail ? (
        <>
          <EventTypes domain={domain} plugin={plugin} detail={detail} />
          <Tools domain={domain} plugin={plugin} tools={detail.manifest.tools} />
          <Info version={plugin.installed_version} source={source} />
        </>
      ) : (
        !out && <Loading label={t("plugins.loading")} />
      )}
    </Page>
  );
}

function Upgrade({ domain, plugin, version, out }: { domain: string; plugin: Plugin; version: string; out: boolean }) {
  const t = useT();
  const at = `plugin:${plugin.id}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  return (
    <Button
      tone="primary"
      disabled={out || busy}
      onClick={() =>
        runDetached(
          "plugins.upgrade",
          attempt(at, () => startUpgrade(domain, plugin)),
        )
      }
    >
      {busy ? t("plugins.updating") : t("plugins.updateTo", { version })}
    </Button>
  );
}

/** What stops the plugin, and the way out of it. Nothing while it works. */
function TroubleBar({ domain, plugin, out }: { domain: string; plugin: Plugin; out: boolean }) {
  const t = useT();
  const now = useStore((s) => s.snap.now);
  const trouble = troubleOf(t, plugin, now);
  if (!trouble) return null;
  const { remedy } = trouble;
  const why = plugin.state === "failed" ? plugin.problem : undefined;
  return (
    <div role="status" className="flex min-h-group items-center gap-2 rounded-card bg-surface px-2 py-1 shadow-raised">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`text-base wrap-anywhere ${trouble.quiet ? "text-text" : "text-err"}`}>{trouble.text}</span>
        {why && <span className="text-small text-text2 wrap-anywhere select-text">{why}</span>}
      </span>
      {remedy && (
        <Button tone="primary" disabled={out} onClick={() => applyRemedy(domain, plugin, remedy)}>
          {remedyLabel(t, plugin, remedy)}
        </Button>
      )}
    </div>
  );
}

function Info({ version, source }: { version: string; source: ReactNode }) {
  const t = useT();
  return (
    <Part title={t("plugins.info")}>
      <dl className="props m-0 gap-x-3 text-base">
        <dt className="py-tight text-text2">{t("plugins.version")}</dt>
        <dd className="m-0 py-tight text-text select-text">{version}</dd>
        {source !== undefined && (
          <>
            <dt className="py-tight text-text2">{t("plugins.source")}</dt>
            <dd className="m-0 min-w-0 py-tight text-text">{source}</dd>
          </>
        )}
      </dl>
    </Part>
  );
}

function RepositoryLink({ name, url }: { name: string; url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-tight text-text no-underline hover:underline">
      <span className="truncate">{name}</span>
      <Icon icon={ExternalLink} className="size-icon-sm shrink-0 text-text3" />
    </a>
  );
}

/** The same page before it is installed: with what it may do, and Install. */
function Offer({ offered }: { offered: Offered }) {
  const t = useT();
  const { domain, offer, library, folder } = offered;
  const { manifest } = offer;
  const domainName = useDomainName(domain);
  const at = `offer:${offer.path}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  const installed = usePlugins(domain).some((one) => one.kind === manifest.id);
  // One like it is there already: updating it and adding another account are different things, so ask.
  const start = () =>
    installed
      ? usePluginPages.getState().ask({ kind: "install", offered })
      : runDetached(
          "plugins.install",
          attempt(at, () => install(offered)),
        );
  return (
    <Page name={manifest.name}>
      <Head domain={domain} icon={offer.icon} name={manifest.name} text={domainName === undefined ? "" : t("plugins.installIn", { domain: domainName })}>
        <Button tone="primary" disabled={busy} onClick={start}>
          {t(busy ? "plugins.installing" : "plugins.install")}
        </Button>
      </Head>
      <RowFailure at={at} fallback="plugins.errors.install" />
      <p className="m-0 text-base text-text">{manifest.description}</p>
      {manifest.events.length > 0 && (
        <Part title={t("plugins.events")} count={manifest.events.length}>
          <Names names={manifest.events.map((event) => event.name)} />
        </Part>
      )}
      {manifest.tools.length > 0 && (
        <Part title={t("plugins.tools")} count={manifest.tools.length}>
          <Names names={manifest.tools.map((tool) => tool.title)} />
        </Part>
      )}
      <Part title={t("plugins.permissions")}>
        <div className="py-1">
          <Permissions hosts={manifest.hosts} tools={manifest.tools.length > 0} />
        </div>
      </Part>
      <Info version={manifest.version} source={library ? <RepositoryLink name={library.name} url={library.url} /> : <span className="wrap-anywhere select-text">{folder}</span>} />
    </Page>
  );
}

function Names({ names }: { names: readonly string[] }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {names.map((name) => (
        <li key={name} className="flex min-h-option items-center text-base text-text">
          {name}
        </li>
      ))}
    </ul>
  );
}
