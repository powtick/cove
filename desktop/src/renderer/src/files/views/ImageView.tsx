import { Minus, Plus } from "lucide-react";
import { useRef, useState, type WheelEvent } from "react";
import { useT } from "../../i18n";
import { IconButton } from "../../ui/IconButton";

/** The zoom steps: fit, then these scales of the picture's own size. */
const STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 8];

/**
 * A picture in the file page (design/files.md §7): fitted to the page at first, then zoomed in steps with − and +
 * or the pointer's pinch (⌃ and the wheel); the size in the middle goes between fit and its own size. Zoomed, it
 * scrolls both ways.
 */
export function ImageView({ src, name }: { src: string; name: string }) {
  const t = useT();
  const [scale, setScale] = useState<number | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const fitted = () => {
    const el = img.current;
    return el && natural ? el.clientWidth / natural.w : 1;
  };
  const step = (dir: 1 | -1) => {
    const now = scale ?? fitted();
    const next = dir > 0 ? STEPS.find((s) => s > now + 0.001) : [...STEPS].reverse().find((s) => s < now - 0.001);
    setScale(next ?? now);
  };
  const wheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const now = scale ?? fitted();
    setScale(Math.min(8, Math.max(0.1, now * Math.exp(-e.deltaY / 200))));
  };
  const label = scale === null ? t("files.fit") : `${Math.round(scale * 100)}%`;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-file-view="image">
      <div onWheel={wheel} className="min-h-0 min-w-0 flex-1 overflow-auto">
        <div className={`flex items-center justify-center p-2 ${scale === null ? "h-full w-full" : "min-h-full min-w-full w-max"}`}>
          <img
            ref={img}
            src={src}
            alt={name}
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            className={scale === null ? "block max-h-full max-w-full object-contain" : "block max-w-none"}
            style={scale !== null && natural ? { width: natural.w * scale, height: natural.h * scale } : undefined}
          />
        </div>
      </div>
      <div className="absolute right-2 bottom-2 flex items-center rounded-pill bg-surface shadow-pop">
        <IconButton icon={Minus} small label={t("files.zoomOut")} onClick={() => step(-1)} />
        <button
          type="button"
          onClick={() => setScale(scale === null ? 1 : null)}
          title={scale === null ? t("files.actualSize") : t("files.fit")}
          aria-label={scale === null ? t("files.actualSize") : t("files.fit")}
          className="h-act min-w-act rounded-item px-tight font-mono text-caption text-text2 tabular-nums outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          {label}
        </button>
        <IconButton icon={Plus} small label={t("files.zoomIn")} onClick={() => step(1)} />
      </div>
    </div>
  );
}
