import type { ReactNode } from "react";
import type { Step } from "../data/update-rounds";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { CoveLogo } from "../marks/CoveLogo";
import { PlatformLogo } from "../marks/PlatformLogo";
import { isThisDevice, useSettings } from "../settings/store";
import { type Agent, offlineText, type RoleCard } from "../shared";
import { useStore } from "../store";
import { ResultDot } from "../ui/Form";
import { hubsOf, machinesOf, TAG, useWhen } from "./model";
import { CardResources } from "./Resources";
import type { AgentInfo } from "./setups";
import { useDevices } from "./store";

/*
 * The cards on the device module's graph (modules §4): one per connection, so a device with two roles here
 * shows twice. The whole card is the button that opens its drawer; pointing at a resource row or an agent
 * mark tells its details, clicking it is clicking the card. Out of reach, every card shows as it last was,
 * faded, without resources or update states.
 */

/** Where a card sits for the arrow keys: nodes, the hub, clients (left to right). */
const COLUMN = { node: 0, hub: 1, client: 2 } as const;

/** What a node's failed update says for the hub's name of the reason; a newer hub may send one we do not know. */
function failureKey(error: string | undefined): string {
  if (error === "download_failed" || error === "release_unavailable") return "settings.update.failedDownload";
  if (error === "signature_invalid") return "settings.update.failedIntegrity";
  if (error === "rollback_start_failed" || error === "update_unsupported") return "settings.update.failedInstall";
  return "devices.updateFailed";
}

/** A step of Update All at a row's end: Updating, Updated, or a red dot and Update failed; the node's own page passes the reason. */
export function StepText({ step, error }: { step: Step; error?: string | undefined }) {
  const t = useT();
  const text = step === "updating" ? t("devices.updating") : step === "updated" ? t("devices.updated") : t(failureKey(error));
  return (
    <span className="flex shrink-0 items-center gap-tight text-caption text-text2" data-update={step}>
      {step === "failed" && <ResultDot result="failed" />}
      {text}
    </span>
  );
}

type Installed = AgentInfo & { name: string };

/** The agents installed on a node, by mark: one not signed in is faded; one not installed is not drawn. */
function AgentMarks({ agents }: { agents: readonly Installed[] }) {
  const mono = useStore((s) => s.marks === "mono");
  return (
    <span className="flex flex-wrap items-center gap-tight" data-agents>
      {agents.map((a) => (
        <span key={a.id ?? a.agent} title={a.name} data-agent={a.agent} className={`flex size-mark ${a.logged_in === false ? "faded" : ""}`}>
          <Logo agent={a.agent as Agent} mono={mono} />
        </span>
      ))}
    </span>
  );
}

/**
 * One card. `selected`: its drawer is open (a `lineStrong` edge); `lit`: the pointer or the focus is on
 * one of this device's cards here, so all of them take the edge.
 */
export function Card({
  domain,
  card,
  out,
  selected,
  lit,
  index,
  width,
  onLit,
  onOpen,
}: {
  domain: string;
  card: RoleCard;
  out: boolean;
  selected: boolean;
  lit: boolean;
  index: number;
  width: string;
  onLit: (device: string | null) => void;
  onOpen: () => void;
}) {
  const t = useT();
  const dev = card.device;
  const node = useSettings((s) => (card.role === "node" ? machinesOf(s.data)[dev.id] : undefined));
  const agents = card.status === "offline" ? [] : (node?.agents.filter((a) => a.installed !== false).map((a) => ({ ...a, name: a.name || t(`agent.${a.agent}`) })) ?? []);
  const domainName = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.name ?? domain);
  const label = card.role === "hub" ? `${domainName} · ${t("devices.roles.hub")}` : `${dev.name} · ${t(`devices.roles.${card.role}`)}`;
  return (
    <button
      type="button"
      data-card={`${card.role}:${dev.id}`}
      data-role={card.role}
      data-device={dev.id}
      data-status={card.status}
      data-col={COLUMN[card.role]}
      data-idx={index}
      data-lit={lit ? "true" : "false"}
      data-selected={selected ? "true" : "false"}
      aria-label={label}
      aria-description={agents.length ? agents.map((a) => a.name).join(", ") : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onPointerEnter={() => onLit(dev.id)}
      onPointerLeave={() => onLit(null)}
      onFocus={() => onLit(dev.id)}
      onBlur={() => onLit(null)}
      className={`relative flex shrink-0 flex-col gap-1 rounded-card bg-surface px-2 py-1 text-left shadow-raised outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${width} ${selected || lit ? "ring-1 ring-line-strong" : ""}`}
    >
      {card.role === "hub" ? (
        <HubBody domain={domain} card={card} out={out} />
      ) : card.role === "node" ? (
        <NodeBody domain={domain} card={card} out={out} agents={agents} lastSeen={node?.last_seen} />
      ) : (
        <ClientBody card={card} out={out} />
      )}
    </button>
  );
}

/** The first line of a card: logo, name, then what sits at its end. */
function Line({ logo, name, tag, end, faded }: { logo: ReactNode; name: string; tag?: ReactNode; end?: ReactNode; faded: boolean }) {
  return (
    <span className={`flex min-w-0 flex-wrap items-start gap-x-1 ${faded ? "faded" : ""}`}>
      <span className="flex min-w-0 items-start gap-1">
        <span className="flex h-(--text-base--line-height) shrink-0 items-center">{logo}</span>
        <span className="min-w-0 text-base break-words text-text" data-name>
          {name}
        </span>
      </span>
      {tag}
      {end && <span className="ml-auto flex min-h-(--text-base--line-height) items-center">{end}</span>}
    </span>
  );
}

function usePlatformLogo(platform: RoleCard["device"]["platform"]) {
  const t = useT();
  return <PlatformLogo platform={platform} label={t(`settings.platforms.${platform}`)} className="text-text2" />;
}

/** The hub: the Cove mark and the domain's name, the round's step; “Hub · device”; a failed backup underneath. */
function HubBody({ domain, card, out }: { domain: string; card: RoleCard; out: boolean }) {
  const t = useT();
  const name = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.name ?? domain);
  const hub = hubsOf(useSettings((s) => s.data))[domain];
  const step = useDevices((s) => s.rounds[domain]?.hub ?? null);
  const logo = usePlatformLogo(card.device.platform);
  const failed = !out && hub?.backup.last !== undefined && hub.backup.last.result !== "ok";
  return (
    <>
      <Line logo={<CoveLogo className="size-mark text-text" />} name={name} end={!out && step ? <StepText step={step} /> : null} faded={out} />
      <span className={`flex min-w-0 items-center gap-1 ${out ? "faded" : ""}`}>
        {logo}
        <span className="min-w-0 truncate text-caption text-text2">{t("devices.hubOn", { name: card.device.name })}</span>
      </span>
      {failed && (
        <span className="-mx-2 -mb-1 flex items-center gap-tight border-t border-hair2 px-2 py-tight text-caption text-text2" data-backup="failed">
          <ResultDot result="failed" />
          {t("devices.backupFailed")}
        </span>
      )}
    </>
  );
}

/** A node: the device and its state; its resources and agents while it is online. */
function NodeBody({ domain, card, out, agents, lastSeen }: { domain: string; card: RoleCard; out: boolean; agents: readonly Installed[]; lastSeen: string | undefined }) {
  const t = useT();
  const now = useStore((s) => s.snap.now);
  const step = useDevices((s) => s.rounds[domain]?.nodes[card.device.id] ?? null);
  const logo = usePlatformLogo(card.device.platform);
  const offline = card.status === "offline";
  const end = out ? null : offline ? (
    <span className="flex items-center gap-tight text-caption text-text2" data-offline>
      <ResultDot result="offline" />
      {offlineText(lastSeen, now, t)}
    </span>
  ) : step ? (
    <StepText step={step} />
  ) : null;
  const usage = !out && !offline && card.usage ? card.device.info.usage : undefined;
  return (
    <>
      <Line logo={logo} name={card.device.name} tag={isThisDevice(card.device.id) ? <span className={TAG}>{t("devices.thisDevice")}</span> : null} end={end} faded={out || offline} />
      {usage && <CardResources domain={domain} usage={usage} />}
      {agents.length > 0 && (
        <span className={out ? "faded" : ""}>
          <AgentMarks agents={agents} />
        </span>
      )}
    </>
  );
}

/** A client: one line, ending in This device or when it was last online. */
function ClientBody({ card, out }: { card: RoleCard; out: boolean }) {
  const t = useT();
  const when = useWhen();
  const logo = usePlatformLogo(card.device.platform);
  const mine = isThisDevice(card.device.id);
  const end = mine ? t("devices.thisDevice") : card.device.client ? when(card.device.client.last_seen) : "";
  return <Line logo={logo} name={card.device.name} end={end ? <span className="text-caption text-text2">{end}</span> : null} faded={out} />;
}
