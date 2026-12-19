import { Maximize2, Minimize2 } from "lucide-react";
import { createContext, type ReactNode, use } from "react";
import { useT } from "../i18n";
import { LightsSpacer } from "../nav/lights";
import { SIZE } from "../shared";
import { WindowControls } from "../sidebar/WindowControls";
import { IconButton } from "../ui/IconButton";
import { PanelEdge, usePanelWidth } from "../ui/PanelEdge";

/**
 * A docked panel narrower than its default `reader`: its bar keeps every action and the name by letting the
 * decorations go (the file's icon, an attachment's word, the words beside the default app's icon on Open).
 */
export const CompactBar = createContext(false);

/**
 * The right panel's frame for the file panel and an attachment (files.md §1). Docked it sits beside the conversation,
 * `width` wide with the draggable edge on its left. Enlarged it covers the whole window (`data-enlarged`; app.css hides
 * the rest, which keeps its place: a stand-in holds the panel's width, so nothing under it moves or reflows) and is
 * the same element throughout, so a frame, an editor or a scroll position inside it stays as it was; only a docked
 * panel is enlarged. Below the docking width it is the details area.
 */
export function PanelFrame({ label, kind, docked, enlarged, room, children }: { label: string; kind: "files" | "attachment"; docked: boolean; enlarged: boolean; room: number; children: ReactNode }) {
  const width = usePanelWidth(room);
  const place = !docked ? "relative flex-1" : enlarged ? "fixed inset-0 z-40 bg-win" : "relative shrink-0 border-l border-hair bg-win";
  return (
    <CompactBar value={docked && !enlarged && width < SIZE.reader}>
      {enlarged && <div aria-hidden="true" className="shrink-0" style={{ width }} />}
      <section
        aria-label={label}
        data-file-panel={kind === "files" ? "" : undefined}
        data-attachment-page={kind === "attachment" ? "" : undefined}
        data-enlarged={enlarged ? "" : undefined}
        style={docked && !enlarged ? { width } : undefined}
        className={`flex min-h-0 min-w-0 flex-col ${place}`}
      >
        {docked && !enlarged && <PanelEdge room={room} />}
        {children}
      </section>
    </CompactBar>
  );
}

/**
 * The panel's top bar. Over the details area or the whole window it moves the window and starts with room for the
 * window's controls (the OS's traffic lights: all of them over the window, where they run into it over the details area).
 * `loose`: a unit between its items (the tree's bar) rather than half of one.
 */
export function PanelBar({ docked, enlarged, loose = false, children }: { docked: boolean; enlarged: boolean; loose?: boolean; children: ReactNode }) {
  const compact = use(CompactBar);
  return (
    <header className={`flex h-bar shrink-0 items-center ${loose ? "gap-1" : "gap-tight"} ${compact ? "px-1" : "px-2"} ${docked && !enlarged ? "" : "drag"}`}>
      {enlarged ? (
        // A unit after the window's controls whatever the bar's gap, as the controls row leaves before its button.
        <span className={`flex shrink-0 ${loose ? "" : "mr-tight"}`}>
          <WindowControls />
        </span>
      ) : (
        !docked && <LightsSpacer />
      )}
      {children}
    </header>
  );
}

/** A multi-part read keeps the current tree or file in place until the entire version is ready. */
export function ReadProgress({ percent }: { percent: number | null | undefined }) {
  const t = useT();
  if (percent == null) return null;
  return (
    <span role="progressbar" aria-label={t("files.title")} aria-valuenow={percent} className="shrink-0 font-mono text-caption text-text2">
      {percent}%
    </span>
  );
}

/** What a compact bar lets go of: the file's icon, an attachment's word. */
export function Decoration({ children }: { children: ReactNode }) {
  return use(CompactBar) ? null : children;
}

/** “Enlarge Preview” and, enlarged, “Restore Right Panel”: before × in the bar of a docked file panel or attachment. */
export function EnlargeButton({ enlarged, onClick }: { enlarged: boolean; onClick: () => void }) {
  const t = useT();
  return <IconButton icon={enlarged ? Minimize2 : Maximize2} label={t(enlarged ? "files.restore" : "files.enlarge")} onClick={onClick} />;
}
