import { domainNameFits } from "@cove/backend/ops";
import { Bot, Brain, ChevronLeft, DatabaseBackup, Network, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { checkUpdatesOnHub, deviceClientsOnHub, deviceCommand } from "../data/device-web";
import { live } from "../data/live";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { PlatformLogo } from "../marks/PlatformLogo";
import { isThisDevice, useSettings } from "../settings/store";
import { agentsSummary, type DomainDevice, deviceIn } from "../shared";
import { type DrawerPage, type Drawer as DrawerState, useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { AddNode, JoinDomain, PairClient } from "./AddDevice";
import { AgentsAll, AgentsPage } from "./Agents";
import { StepText } from "./Cards";
import { DomainLogo } from "./DomainLogo";
import { CategoryRow, DangerRow, Failed, Group, NameRow, Row } from "./DrawerParts";
import { BackupPage, ConnectionPage } from "./HubPages";
import { ModelsPage } from "./Models";
import { hubsOf, machinesOf, TAG, useDeviceData, useWhen } from "./model";
import { drawerBack } from "./navigation";
import { useProviderCount } from "./providers";
import { StatusCard } from "./Resources";
import { behind } from "./simulate";
import { useDevices } from "./store";

/*
 * The drawer on the right of the device module (modules §4“drawer”): `drawer` (372) wide, it pushes the canvas
 * narrower and covers nothing. A card's first layer is titled by its role (so a device's two cards tell
 * apart); a second layer leads back with “‹ device” (the hub's “‹ domain”) and names its category on its
 * first line. × closes it, as do a click on the canvas's blank and Esc layer by layer (keys.ts).
 */

const CATEGORY: Record<DrawerPage, string> = {
  models: "devices.categories.models",
  backup: "devices.categories.backup",
  connection: "devices.categories.connection",
  agents: "devices.categories.agents",
};
const TITLE: Record<Exclude<DrawerState["kind"], "card">, string> = { addNode: "devices.addNode", pairClient: "devices.pairClient", joinDomain: "devices.joinDomain" };

/** The drawer's head: its title, or on a second layer the way back to the first; × at the right. */
function DrawerHead({ title, backTo }: { title: string; backTo: string | null }) {
  const t = useT();
  const openDrawer = useStore((s) => s.openDrawer);
  return (
    <header className="drag flex h-bar shrink-0 items-center gap-1 px-2">
      {backTo !== null ? (
        <button
          type="button"
          aria-label={t("devices.back", { name: backTo })}
          onClick={drawerBack}
          className="no-drag -ml-1 flex h-hit min-w-0 items-center gap-tight rounded-item px-1 text-small text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          <Icon icon={ChevronLeft} />
          <span className="truncate">{backTo}</span>
        </button>
      ) : (
        <h2 className="m-0 min-w-0 truncate text-small font-semibold text-text">{title}</h2>
      )}
      <span className="flex-1" />
      <IconButton icon={X} label={t("devices.close")} onClick={() => openDrawer(null)} />
    </header>
  );
}

/** `full`: the one-column layout, where the drawer takes the canvas's place. */
export function DrawerPanel({ domain, out, full }: { domain: string; out: boolean; full: boolean }) {
  const t = useT();
  const drawer = useStore((s) => s.drawer);
  const snap = useStore((s) => s.snap);
  const data = useDeviceData();
  if (!drawer) return null;
  const dev = drawer.kind === "card" ? deviceIn(snap, data, domain, drawer.id) : null;
  if (drawer.kind === "card" && !dev) return null;
  const title = drawer.kind === "card" ? t(`devices.roles.${drawer.role}`) : t(TITLE[drawer.kind]);
  const domainName = snap.domains.find((d) => d.id === domain)?.name ?? domain;
  const backTo = drawer.kind === "card" && drawer.page ? (drawer.role === "hub" ? domainName : (dev?.name ?? "")) : null;
  return (
    <aside
      data-drawer={drawer.kind === "card" ? `${drawer.role}${drawer.page ? `/${drawer.page}` : ""}` : drawer.kind}
      aria-label={title}
      className={`flex h-full flex-col bg-canvas ${full ? "min-w-0 flex-1" : "w-drawer shrink-0 border-l border-hair"}`}
    >
      <DrawerHead title={title} backTo={backTo} />
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3">
        {drawer.kind === "card" && drawer.page && (
          <div className="flex min-h-button items-center justify-between gap-1 pr-2 pl-1">
            <h2 className="m-0 text-title text-text">{t(CATEGORY[drawer.page])}</h2>
            {drawer.page === "agents" && dev && <AgentsAll id={dev.id} out={out} />}
          </div>
        )}
        <DrawerBody drawer={drawer} domain={domain} dev={dev} out={out} />
      </div>
    </aside>
  );
}

function DrawerBody({ drawer, domain, dev, out }: { drawer: DrawerState; domain: string; dev: DomainDevice | null; out: boolean }) {
  if (drawer.kind === "addNode") return <AddNode domain={domain} />;
  if (drawer.kind === "pairClient") return <PairClient domain={domain} />;
  if (drawer.kind === "joinDomain") return <JoinDomain />;
  if (!dev) return null;
  if (drawer.page === "models") return <ModelsPage key={domain} domain={domain} out={out} />;
  if (drawer.page === "backup") return <BackupPage domain={domain} out={out} />;
  if (drawer.page === "connection") return <ConnectionPage domain={domain} out={out} />;
  if (drawer.page === "agents") return <AgentsPage id={dev.id} out={out} />;
  if (drawer.role === "hub") return <HubLayer domain={domain} dev={dev} out={out} />;
  if (drawer.role === "node") return <NodeLayer domain={domain} dev={dev} out={out} />;
  return <ClientLayer domain={domain} dev={dev} out={out} />;
}

function useLogo(dev: DomainDevice) {
  const t = useT();
  return <PlatformLogo platform={dev.platform} label={t(`settings.platforms.${dev.platform}`)} className="text-text2" />;
}

/** The device's resources, when it is online and the hub can be reached. */
function Status({ domain, dev, out, named = false }: { domain: string; dev: DomainDevice; out: boolean; named?: boolean }) {
  if (out || dev.status !== "online" || !dev.info.usage) return null;
  return <StatusCard domain={domain} usage={dev.info.usage} name={named ? dev.name : undefined} />;
}

/** The hub: the domain's name, its device's status, model services, backups and connection, the version and Update All, leaving. */
function HubLayer({ domain, dev, out }: { domain: string; dev: DomainDevice; out: boolean }) {
  const t = useT();
  const name = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.name ?? domain);
  const data = useSettings((s) => s.data);
  const hub = hubsOf(data)[domain];
  const providers = useProviderCount(domain);
  const openDrawer = useStore((s) => s.openDrawer);
  const page = (p: DrawerPage) => () => openDrawer({ kind: "card", role: "hub", id: dev.id, page: p });
  const failed = !out && hub?.backup.last !== undefined && hub.backup.last.result !== "ok";
  return (
    <>
      <OpsBanner opKey={`domain:${domain}`} />
      <NameRow mark={<DomainLogo id={domain} off={out} />} name={name} renameKey={`domain:${domain}`} off={out} problem={(v) => (domainNameFits(v) ? null : t("devices.nameTooLong"))} />
      <Status domain={domain} dev={dev} out={out} named />
      <Group>
        <CategoryRow
          icon={Brain}
          page="models"
          label={t("devices.categories.models")}
          end={providers > 0 ? <span className="shrink-0 text-base text-text2">{providers}</span> : null}
          onOpen={page("models")}
        />
        <CategoryRow icon={DatabaseBackup} page="backup" label={t("devices.categories.backup")} end={failed ? <Failed text={t("devices.backupFailed")} /> : null} onOpen={page("backup")} />
        <CategoryRow icon={Network} page="connection" label={t("devices.categories.connection")} onOpen={page("connection")} />
      </Group>
      <Group>
        <HubVersion domain={domain} out={out} />
      </Group>
      <DangerRow
        label={t("devices.leave", { name })}
        ask={{ title: t("devices.leaveAsk", { name }), body: t("devices.leaveStop"), action: t("devices.leaveOk") }}
        stop={{ kind: "leave", domain, id: dev.id }}
      />
    </>
  );
}

/** The hub's version row: the version and Check for Updates, or Update All with a newer one out; during a round its progress; after a failed one, Retry. */
function HubVersion({ domain, out }: { domain: string; out: boolean }) {
  const t = useT();
  const data = useSettings((s) => s.data);
  const round = useDevices((s) => s.rounds[domain]);
  const [pending, setPending] = useState(false);
  const [checkRequested, setCheckRequested] = useState(false);
  const hub = hubsOf(data)[domain];
  if (!hub) return null;
  const latest = live ? hub.available : data.latest_node;
  const checking = !out && (hub.checking === true || checkRequested);
  const submit = (version: string | null) => {
    if (!live) return useDevices.getState().updateAll(domain, version === null);
    setPending(true);
    runDetached(
      "device.update",
      deviceCommand(domain, { version }).finally(() => setPending(false)),
    );
  };
  const check = () => {
    if (!live) return useDevices.getState().checkUpdates(domain);
    setCheckRequested(true);
    runDetached(
      "device.check",
      checkUpdatesOnHub(domain).finally(() => setCheckRequested(false)),
    );
  };
  let value: ReactNode;
  if (!out && round?.state === "running") value = <span className="text-base text-text2">{t("devices.updateProgress", { done: round.done, total: round.total })}</span>;
  else if (!out && round?.state === "failed")
    value = (
      <>
        <span className="text-base text-text2">{round.hub === "failed" ? t("devices.updateFailed") : t("devices.updateFailedN", { n: round.failed })}</span>
        <Button disabled={pending} onClick={() => submit(null)}>
          {t("devices.retry")}
        </Button>
      </>
    );
  else {
    const ask = () => {
      if (!latest) return;
      const n = behind(domain, latest).all.length;
      useConfirm.getState().open({
        title: t("devices.updateAsk", { v: latest }),
        body: n > 0 ? t("devices.updateWhat", { n, v: latest }) : t("devices.updateWhatHub", { v: latest }),
        action: t("devices.updateOk"),
        safe: true,
        run: () => {
          submit(latest);
          return undefined;
        },
      });
    };
    value = (
      <>
        <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-1">
          <span className="shrink-0 font-mono text-code text-text">{hub.hub_version}</span>
          {checking ? <span className="text-base text-text2">{t("devices.checking")}</span> : !out && hub.check_failed && <span className="text-base text-text2">{t("devices.checkFailed")}</span>}
        </span>
        {latest && hub.hub_version !== latest ? (
          <Button disabled={out || pending} onClick={() => setTimeout(ask, 0)}>
            {t("devices.updateAll")}
          </Button>
        ) : (
          !checking && (
            <Button disabled={out || pending} onClick={check}>
              {t("devices.checkUpdates")}
            </Button>
          )
        )}
      </>
    );
  }
  return (
    <div data-version-row="hub" className="contents">
      <Row label={t("devices.version")}>{value}</Row>
      <OpsBanner opKey={`update:${domain}`} />
    </div>
  );
}

/** A node: its device's status, its agents, its version (and its step in a round), removing it. */
function NodeLayer({ domain, dev, out }: { domain: string; dev: DomainDevice; out: boolean }) {
  const t = useT();
  const info = machinesOf(useSettings((s) => s.data))[dev.id];
  const step = useDevices((s) => s.rounds[domain]?.nodes[dev.id] ?? null);
  const error = useDevices((s) => s.rounds[domain]?.errors[dev.id]);
  const openDrawer = useStore((s) => s.openDrawer);
  const logo = useLogo(dev);
  return (
    <>
      <OpsBanner opKey={`device:${dev.id}`} />
      <NameRow mark={logo} name={dev.name} tag={isThisDevice(dev.id) ? <span className={TAG}>{t("devices.thisDevice")}</span> : null} renameKey={`device:${dev.id}`} off={out} />
      <Status domain={domain} dev={dev} out={out} />
      {info && (
        <Group>
          <CategoryRow
            icon={Bot}
            page="agents"
            label={t("devices.categories.agents")}
            end={<span className="shrink-0 text-base text-text2">{agentsSummary(info.agents, t)}</span>}
            onOpen={() => openDrawer({ kind: "card", role: "node", id: dev.id, page: "agents" })}
          />
        </Group>
      )}
      {info && (
        <Group>
          <div data-version-row="node" className="contents">
            <Row label={t("devices.version")}>
              <span className="font-mono text-code text-text">{info.node}</span>
              {!out && step && <StepText step={step} error={error} />}
            </Row>
          </div>
        </Group>
      )}
      {(!live || !dev.roles.includes("hub")) && (
        <DangerRow
          label={t("devices.remove")}
          ask={{ title: t("devices.removeAsk", { name: dev.name }), body: t("devices.removeStop"), action: t("devices.removeOk") }}
          stop={{ kind: "remove", domain, id: dev.id }}
          off={out}
        />
      )}
    </>
  );
}

/** A client: when it was paired and last online, revoking it (not this one: it leaves from the hub's drawer). */
function ClientLayer({ domain, dev, out }: { domain: string; dev: DomainDevice; out: boolean }) {
  const t = useT();
  const when = useWhen();
  const logo = useLogo(dev);
  const mine = isThisDevice(dev.id);
  const revoke = (clientId?: string) => (
    <DangerRow
      label={t("devices.revoke")}
      ask={{ title: t("devices.revokeAsk", { name: dev.name }), body: t("devices.revokeStop", { name: dev.name }), action: t("devices.revokeOk") }}
      stop={{ kind: "revoke", domain, id: dev.id, ...(clientId ? { clientId } : {}) }}
      off={out}
    />
  );
  const pairings = live
    ? deviceClientsOnHub(domain, dev.id).map((c) => ({ id: c.id, paired: c.paired_at, seen: c.current || c.online ? null : (c.last_seen_at ?? c.paired_at), current: c.current }))
    : dev.client
      ? [{ id: undefined, paired: dev.client.paired_at, seen: mine ? null : dev.client.last_seen, current: mine }]
      : [];
  return (
    <>
      <OpsBanner opKey={`device:${dev.id}`} />
      <NameRow mark={logo} name={dev.name} tag={mine ? <span className={TAG}>{t("devices.thisDevice")}</span> : null} renameKey={`device:${dev.id}`} off={out} />
      {pairings.map((p) => (
        <div key={p.id ?? "sample"} className="flex flex-col gap-2">
          <Group>
            <Row label={t("devices.pairedAt")}>{when(p.paired)}</Row>
            {!p.current && <Row label={t("devices.lastOnline")}>{p.seen ? when(p.seen) : t("devices.online")}</Row>}
          </Group>
          {!p.current && revoke(p.id)}
        </div>
      ))}
    </>
  );
}
