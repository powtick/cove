import { create } from "zustand";
import { useT } from "../i18n";
import { SIZE } from "../shared";
import { ResizeHandle } from "./ResizeHandle";

const WIDTH_KEY = "cove.desktop.panelWidth";

function savedWidth(): number {
  const n = Number(globalThis.localStorage?.getItem(WIDTH_KEY));
  return Number.isFinite(n) && n >= SIZE.reader && n <= SIZE["reader-max"] ? n : SIZE.reader;
}

const useWidth = create<number>()(savedWidth);

/** The widest the right panel gets in a detail area `room` wide: at least `reader`, up to `reader-max` while keeping `content-min` for the conversation. */
const panelMax = (room: number) => Math.max(SIZE.reader, Math.min(SIZE["reader-max"], room - SIZE["content-min"]));

/** The panel's width, dragged or reset: between `reader` and `panelMax`. */
function setWidth(width: number, room: number) {
  const w = Math.round(Math.min(panelMax(room), Math.max(SIZE.reader, width)));
  useWidth.setState(w, true);
  globalThis.localStorage?.setItem(WIDTH_KEY, String(w));
}

/** The right panel's width in a detail area `room` wide (0: not measured yet): what was dragged, as far as it fits. */
export function usePanelWidth(room: number): number {
  const width = useWidth();
  return room ? Math.min(width, panelMax(room)) : width;
}

/** The right panel's left edge, the plan reader's too: dragged between `reader` and `panelMax`, double-click for `reader`. */
export function PanelEdge({ room }: { room: number }) {
  const t = useT();
  const width = usePanelWidth(room);
  return <ResizeHandle label={t("files.resize")} side="left" width={width} min={SIZE.reader} max={panelMax(room)} reset={SIZE.reader} onWidth={(w) => setWidth(w, room)} />;
}
