import { create } from "zustand";
import { useT } from "../i18n";
import { SIZE } from "../shared";
import { ResizeHandle } from "./ResizeHandle";

const WIDTH_KEY = "cove.desktop.panelWidth";

function savedWidth(): number {
  const n = Number(globalThis.localStorage?.getItem(WIDTH_KEY));
  return Number.isFinite(n) && n >= SIZE["reader-min"] && n <= SIZE["reader-max"] ? n : SIZE.reader;
}

const useWidth = create<number>()(savedWidth);

/** The widest the right panel gets in a detail area `room` wide: up to `reader-max` while the conversation keeps `content-drag-min`. */
const panelMax = (room: number) => Math.max(SIZE["reader-min"], Math.min(SIZE["reader-max"], room - SIZE["content-drag-min"]));

function remember(width: number) {
  useWidth.setState(width, true);
  globalThis.localStorage?.setItem(WIDTH_KEY, String(width));
}

/** The right panel's width in a detail area `room` wide (0: not measured yet): what was dragged, as far as it fits. */
export function usePanelWidth(room: number): number {
  const width = useWidth();
  return room ? Math.min(width, panelMax(room)) : width;
}

/**
 * The right panel's left edge (files, plan, Agent details): dragged between `reader-min` and `panelMax`, double-click
 * for `reader`. A drag that leaves the width where it is (pressed against a limit) keeps the remembered width, so a
 * width dragged in a wider window comes back there.
 */
export function PanelEdge({ room }: { room: number }) {
  const t = useT();
  const width = usePanelWidth(room);
  const max = panelMax(room);
  const drag = (w: number) => {
    const next = Math.round(Math.min(max, Math.max(SIZE["reader-min"], w)));
    if (next !== width) remember(next);
  };
  return <ResizeHandle label={t("files.resize")} side="left" width={width} min={SIZE["reader-min"]} max={max} reset={SIZE.reader} onWidth={drag} onReset={() => remember(SIZE.reader)} />;
}
