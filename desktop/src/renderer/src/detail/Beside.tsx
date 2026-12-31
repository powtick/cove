import { MessagesSquare, X } from "lucide-react";
import type { ReactNode } from "react";
import { dismissEvent, useEventPanel } from "../events/panel";
import { useT } from "../i18n";
import { besideOf } from "../panes";
import { besideRoom } from "../room";
import { SIZE, sessionTitle } from "../shared";
import type { Pane } from "../state";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { SessionPane, TitleBar, useFound } from "./Detail";
import { Loading } from "./Loading";

interface DrawerProps {
  /** What its bar offers before the ×. */
  action: (pane: Pane) => ReactNode;
  /** Before the title: the way back to what the session was opened from. */
  start?: ReactNode;
  /** The ×, where more than the session closes with it. */
  onClose?: () => void;
}

/**
 * The drawer of the page on screen (topics §3, inbox §4, modules §2): a session next to what the page shows, with all a
 * session's page has.
 */
export function Beside(props: DrawerProps) {
  const id = useStore((s) => besideOf(s)?.id);
  const face = useStore((s) => besideOf(s)?.face);
  return id !== undefined && face !== undefined && <Drawer key={id} pane={{ id, face }} {...props} />;
}

/** Leads out of the drawer: its session on the sessions page. */
export function ToSessions({ pane }: { pane: Pane }) {
  const t = useT();
  return <IconButton icon={MessagesSquare} label={t("detail.toSessions")} onClick={() => useStore.getState().openSession(pane.id, pane.face)} />;
}

/** Where there is no room for both it covers the page under it. Its left edge drags. */
function Drawer({ pane, action, start, onClose }: DrawerProps & { pane: Pane }) {
  const t = useT();
  const found = useFound(pane.id);
  const width = useStore((s) => besideRoom(s).width);
  const max = useStore((s) => besideRoom(s).max);
  const over = useStore((s) => besideRoom(s).over);
  const { closeBeside, setBesideWidth } = useStore.getState();
  const close = (
    <IconButton
      icon={X}
      label={t("detail.closeBeside")}
      onClick={() => {
        if (useEventPanel.getState().source?.viewing) dismissEvent();
        (onClose ?? closeBeside)();
      }}
    />
  );
  return (
    <aside data-beside={pane.id} data-over={over ? "" : undefined} aria-label={found ? sessionTitle(found.session, t) : undefined} className="beside" style={{ width }}>
      {found ? (
        <SessionPane
          start={start}
          found={found}
          pane={pane}
          aside
          end={
            <>
              {action(pane)}
              {close}
            </>
          }
        />
      ) : (
        <section data-pane={pane.id} className="flex h-full min-w-0 flex-1 flex-col">
          <TitleBar aside start={start} end={close} />
          <div className="conversation-column">
            <Loading label={t("detail.readingSession")} />
          </div>
        </section>
      )}
      {!over && (
        <ResizeHandle
          label={t("detail.resizeBeside")}
          side="left"
          width={width}
          min={SIZE["content-drag-min"]}
          max={max}
          reset={width}
          onWidth={(next) => setBesideWidth(Math.min(max, Math.max(SIZE["content-drag-min"], next)))}
          onReset={() => setBesideWidth(null)}
        />
      )}
    </aside>
  );
}
