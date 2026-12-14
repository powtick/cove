import { useState } from "react";
import { CoveLogo } from "../marks/CoveLogo";
import { usePlatform } from "../platform";
import { usePendingLink } from "../settings/store";
import { WindowControls } from "../sidebar/WindowControls";
import { useStore } from "../store";
import { DirectConnectForm, type VersionPage } from "./DirectConnectForm";

/**
 * First launch (design/modules.md §5) accepts pasted links and links from the OS. When the client
 * or hub needs a newer version, the card keeps the brand mark and shows the version gate.
 */
export function FirstLaunch() {
  const platform = usePlatform();
  const setFirst = useStore((s) => s.setFirst);
  const incoming = usePendingLink();
  const [page, setPage] = useState<VersionPage | null>(null);
  return (
    <main className="relative flex h-full min-w-0 flex-1 flex-col bg-canvas">
      <div className="drag flex h-bar shrink-0 items-center px-2">{platform.capabilities.insetWindowControls && <WindowControls />}</div>
      <div className="flex flex-1 flex-col items-center justify-center px-3 pb-bar">
        {/* One centered card on the canvas (`onboard` wide, `surface`, `dock`, `dialog` radius). */}
        <div className="flex w-onboard max-w-full flex-col items-center gap-3 rounded-dialog bg-surface px-3 py-4 shadow-dock" data-onboard-card="">
          <CoveLogo className="size-hero text-text" />
          {page === null && <span className="text-title text-text">Cove</span>}
          <div className="w-list max-w-full">
            <DirectConnectForm
              initialLink={incoming.link}
              onPage={setPage}
              onConnected={() => {
                incoming.clear();
                setFirst(false);
              }}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
