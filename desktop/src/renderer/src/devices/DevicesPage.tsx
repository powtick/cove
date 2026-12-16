import { Plus } from "lucide-react";
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { live } from "../data/live";
import type { DomainNotice } from "../data/settings-ops";
import { retryDomainConnectionOnHub, useDomainNotice } from "../data/settings-web";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { PageBar } from "../nav/PageBar";
import { DomainNoticeView } from "../settings/DomainNoticeBanner";
import { devicesFrameWords, shouldShowDevicesBanner } from "../settings/domain-notice";
import { hasAppUpdate, useAppUpdate } from "../settings/update";
import { connectionsOf, currentDomain, isMultiDomain } from "../shared";
import { useStore } from "../store";
import { Button, ResultDot } from "../ui/Form";
import { DrawerPanel } from "./Drawer";
import { useDeviceData } from "./model";
import { Topology } from "./Topology";

/*
 * The device module (modules §4“desktop”): no sidebar; right of the rail the canvas holds the current
 * domain's graph, middled up and down, under the window controls' row (where “+ Join Domain” sits on the
 * right). The drawer opens at the right edge and pushes the canvas narrower; in the one-column layout it
 * takes the canvas's place. A click on the canvas's blank closes it.
 */

/** How long “Connecting” shows after Retry in the sample (the App shows the link's own state). */
const RETRY_MS = 900;

/** The frame's head: the domain's name, and only here whether its hub can be reached (modules §5“When the domain is unusable”). */
function FrameHead({ domain, name, state, notice }: { domain: string; name: string; state: string | undefined; notice: DomainNotice | null }) {
  const t = useT();
  const canUpdate = hasAppUpdate(useAppUpdate());
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!retrying) return;
    const timer = setTimeout(() => setRetrying(false), RETRY_MS);
    return () => clearTimeout(timer);
  }, [retrying]);
  const words = state ? devicesFrameWords(t, state, notice) : "";
  return (
    <header className="flex min-h-hit items-center gap-1 px-1" data-frame-head>
      <h1 className="m-0 min-w-0 truncate text-base font-semibold text-text">{name}</h1>
      {state && (
        <span className="flex shrink-0 items-center gap-tight text-small text-text2" data-domain-conn={retrying ? "connecting" : state}>
          {retrying ? (
            t("devices.connecting")
          ) : (
            <>
              <ResultDot result="offline" />
              {words}
            </>
          )}
        </span>
      )}
      {state === "client_outdated" && canUpdate && (
        <Button tone="ghost" onClick={() => useStore.getState().openSettings("about")}>
          {t("conn.updateApp")}
        </Button>
      )}
      {state && state !== "client_outdated" && !retrying && (
        <Button
          tone="ghost"
          onClick={() => {
            setRetrying(true);
            if (live) retryDomainConnectionOnHub(domain);
          }}
        >
          {t("devices.retry")}
        </Button>
      )}
    </header>
  );
}

function DevicesStatus({
  domain,
  name,
  state,
  notice,
  showBanner,
  onRetry,
}: {
  domain: string;
  name: string;
  state: string | undefined;
  notice: DomainNotice | null;
  showBanner: boolean;
  onRetry: () => void;
}) {
  return (
    <>
      <FrameHead domain={domain} name={name} state={state} notice={notice} />
      {showBanner && notice && shouldShowDevicesBanner(notice) && <DomainNoticeView notice={notice} onRetry={onRetry} />}
    </>
  );
}

export function DevicesMain() {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const tier = useStore((s) => s.tier);
  const drawer = useStore((s) => s.drawer);
  const openDrawer = useStore((s) => s.openDrawer);
  const current = useStore((s) => s.domain);
  const domainId = currentDomain(snap, current);
  const data = useDeviceData();
  const canvas = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const alone = tier === "narrow" && drawer !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the canvas comes back when the one-column drawer closes; observe the new one.
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [alone]);
  const domain = snap.domains.find((d) => d.id === domainId);
  const notice = useDomainNotice(domain?.id);
  if (!domain) return <main className="flex h-full min-w-0 flex-1 bg-canvas" />;
  const out = domain.hub !== undefined;
  const closeOnBlank = (e: MouseEvent) => {
    if (drawer && !(e.target as Element).closest("button, a, input, [role='menu']")) openDrawer(null);
  };
  return (
    <main className="flex h-full min-w-0 flex-1 bg-canvas" data-module="devices">
      {!alone && (
        // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a click on the blank closes the drawer; Esc does from the keyboard (keys.ts)
        <div className="flex min-w-0 flex-1 flex-col" onClick={closeOnBlank}>
          <PageBar>
            <span className="flex-1" />
            {!isMultiDomain(snap) && (
              <span data-join-domain className="no-drag">
                <Button icon={Plus} onClick={() => openDrawer({ kind: "joinDomain" })}>
                  {t("devices.joinDomain")}
                </Button>
              </span>
            )}
          </PageBar>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto px-3 pb-3">
            <div ref={canvas} className="m-auto flex w-full flex-col gap-1">
              <div className="mx-auto flex max-w-full flex-col gap-1">
                <DevicesStatus domain={domain.id} name={domain.name} state={domain.hub} notice={notice} showBanner={live !== null} onRetry={() => retryDomainConnectionOnHub(domain.id)} />
                <OpsBanner opKey={`domain:${domain.id}`} />
                <Topology domain={domain.id} graph={connectionsOf(snap, data, domain.id)} out={out} width={width} />
              </div>
            </div>
          </div>
        </div>
      )}
      {drawer && <DrawerPanel domain={domain.id} out={out} full={alone} />}
    </main>
  );
}
