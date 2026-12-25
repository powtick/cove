import { connectLink } from "@cove/backend/ops";
import { type ReactNode, useEffect } from "react";
import { live } from "../data/live";
import { useT } from "../i18n";
import { DirectConnectForm } from "../onboard/DirectConnectForm";
import { CopyButton } from "../settings/SettingsParts";
import { usePendingLink, useSettings } from "../settings/store";
import { clock, isUsable, SAMPLE_HUB_ID } from "../shared";
import { useStore } from "../store";
import { Button, ResultDot, Segmented } from "../ui/Form";
import { Qr } from "../ui/Qr";
import { Group } from "./DrawerParts";
import { hubsOf } from "./model";
import { joinSampleDomain, useDevices } from "./store";

/*
 * Adding to the current domain (modules §4): Add Node (the install command and the join code, each with its
 * own copy, ten minutes), Pair Client (QR and link, ten minutes), and Join Domain (the first launch's column
 * without the brand). A code at zero turns into “Expired · Generate Again” in place.
 */

const still = new URLSearchParams(location.search).has("still");

function useDomainUnavailable() {
  return useStore((s) => s.domain !== null && !isUsable(s.snap, s.domain));
}

/** Expires in and its countdown; at zero Expired and Generate Again; once a node has joined with it, who joined. */
function Expiry() {
  const t = useT();
  const pairing = useDevices((s) => s.pairing);
  const name = useStore((s) => s.snap.machines.find((m) => m.id === pairing?.joined)?.name);
  const out = useDomainUnavailable();
  const { tick, regenerate } = useDevices.getState();
  // A boolean, so the interval survives the tick that replaces `pairing` every second.
  const active = pairing !== null && pairing.remaining > 0 && !pairing.joined;
  useEffect(() => {
    if (still || !active) return;
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [tick, active]);
  if (!pairing) return null;
  if (pairing.joined)
    return (
      <Line>
        <ResultDot result="ok" />
        <span className="text-base text-text" data-joined>
          {t("devices.joined", { name: name ?? pairing.joined })}
        </span>
      </Line>
    );
  return (
    <Line>
      <span className="min-w-0 flex-1 text-base text-text">{t("devices.expires")}</span>
      {pairing.remaining > 0 ? (
        <span className="font-mono text-code text-text2 tabular-nums" data-expires>
          {clock(pairing.remaining)}
        </span>
      ) : (
        <>
          <span className="text-base text-text3" data-expired>
            {t("devices.expired")}
          </span>
          <Button disabled={out} onClick={regenerate}>
            {t("devices.regenerate")}
          </Button>
        </>
      )}
    </Line>
  );
}

function Line({ children }: { children: ReactNode }) {
  return <div className="flex min-h-option items-center gap-1 px-2 py-tight">{children}</div>;
}

/**
 * One thing to paste on the new device: its name, then the text (mono) with its own copy right after it,
 * wrapping under it when the text is long. Struck through once the ten minutes are up.
 */
function CopyRow({ label, value, copy, dead, field, children }: { children?: ReactNode; label: string; value: string; copy: string; dead: boolean; field: string }) {
  return (
    <div className="flex flex-col gap-1 px-2 py-1" data-copy-row={field}>
      <div className="flex min-h-button flex-wrap items-center justify-between gap-1">
        <span className="text-base text-text">{label}</span>
        {children}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <code className={`rounded-item bg-fill px-1 py-tight font-mono text-code break-all select-text ${dead ? "text-text3 line-through" : "text-text"}`} data-value>
          {value}
        </code>
        {!dead && <CopyButton key={value} text={value} label={copy} tone="secondary" />}
      </div>
    </div>
  );
}

/** Add Node: the install command and the join code, each copied on its own, and ten minutes. */
export function AddNode({ domain }: { domain: string }) {
  const t = useT();
  const pairing = useDevices((s) => s.pairing);
  if (pairing?.kind !== "node" || pairing.domain !== domain) return null;
  if (!pairing.command) return live ? <PairingStatus failed={!!pairing.failed} /> : null;
  const command = pairing.platform === "windows" && pairing.windowsCommand ? pairing.windowsCommand : pairing.command;
  const dead = pairing.remaining <= 0 && !pairing.joined;
  return (
    <Group>
      <CopyRow field="command" label={t("devices.installCommand")} value={command} copy={t("devices.copyCommand")} dead={dead}>
        {pairing.windowsCommand && !dead && (
          <Segmented
            label={t("devices.installCommand")}
            options={["unix", "windows"] as const}
            value={pairing.platform}
            name={(value) => (value === "windows" ? t("settings.platforms.windows") : t("devices.macLinux"))}
            onChange={(platform) => useDevices.setState({ pairing: { ...pairing, platform } })}
          />
        )}
      </CopyRow>
      <CopyRow field="code" label={t("devices.joinCode")} value={pairing.code} copy={t("devices.copyCode")} dead={dead} />
      <Expiry />
    </Group>
  );
}

/** A pairing link as QR, the link itself and Copy Link, then its ten minutes. */
function LinkBlock({ link, dead }: { link: string; dead: boolean }) {
  const t = useT();
  return (
    <Group>
      <div className="flex flex-col items-center gap-1 px-2 py-2">
        <span className={dead ? "faded" : ""}>
          <Qr text={link} label={t("devices.pairClient")} />
        </span>
        <span className={`w-full font-mono text-code wrap-anywhere select-text ${dead ? "text-text3" : "text-text"}`} data-pairing-link>
          {link}
        </span>
        {!dead && (
          <span className="flex w-full justify-end">
            <CopyButton text={link} label={t("devices.copyLink")} tone="secondary" />
          </span>
        )}
      </div>
      <Expiry />
    </Group>
  );
}

function PairingStatus({ failed }: { failed: boolean }) {
  const t = useT();
  const out = useDomainUnavailable();
  return (
    <div role="status" className="flex items-center gap-1 px-1 text-base text-text2">
      {t(failed ? "errors.generic" : "devices.connecting")}
      {failed && (
        <Button disabled={out} onClick={useDevices.getState().regenerate}>
          {t("devices.retry")}
        </Button>
      )}
    </div>
  );
}

/** Pair Client: in the App the hub's link; in the sample one made from the hub's address and pin. */
export function PairClient({ domain }: { domain: string }) {
  const pairing = useDevices((s) => s.pairing);
  const hub = hubsOf(useSettings((s) => s.data))[domain];
  if (pairing?.kind !== "client" || !hub) return null;
  if (live) return pairing.link ? <LinkBlock link={pairing.link} dead={pairing.remaining <= 0} /> : <PairingStatus failed={!!pairing.failed} />;
  const link = connectLink({ hub_id: SAMPLE_HUB_ID, addrs: [hub.address], fingerprint: hub.pin, code: `cvt_${pairing.code.replace("-", "")}` });
  return <LinkBlock link={link} dead={pairing.remaining <= 0} />;
}

/**
 * Join Domain: the pairing column of the first launch; connected, the drawer closes, the window goes over to the new
 * domain, and every domain shows again, so the new one is not hidden by the domain filter.
 */
export function JoinDomain() {
  const incoming = usePendingLink();
  return (
    <div className="flex flex-col rounded-card bg-surface px-2 py-2 shadow-raised" data-join-form>
      <DirectConnectForm
        initialLink={incoming.link}
        onConnected={(domain) => {
          incoming.clear();
          useStore.getState().openDrawer(null);
          useStore.getState().setScope(null);
          if (live) useStore.getState().setDomain(domain.hub_id);
          else joinSampleDomain(connectLink({ hub_id: domain.hub_id, addrs: [...domain.addrs], fingerprint: domain.fingerprint }));
        }}
      />
    </div>
  );
}
