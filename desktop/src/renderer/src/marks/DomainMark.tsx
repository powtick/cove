import { domainLabel, domainTint } from "@cove/backend/ops";
import { useId } from "react";
import { useDomainLogo } from "../data/domain-logos";
import type { Snapshot } from "../shared";
import { useStore } from "../store";

type Domain = Snapshot["domains"][number];

/** A circle's place in the drawing: its left and top edge, and how wide it is. */
type Place = readonly [x: number, y: number, size: number];

const TINTS = [
  ["fill-domain-1", "fill-on-domain-1"],
  ["fill-domain-2", "fill-on-domain-2"],
  ["fill-domain-3", "fill-on-domain-3"],
  ["fill-domain-4", "fill-on-domain-4"],
  ["fill-domain-5", "fill-on-domain-5"],
  ["fill-domain-6", "fill-on-domain-6"],
] as const;

/** The side of a single mark's drawing, and of the one every domain's marks share. */
const SINGLE = 22;
const GROUP = 30;

/** Where two, three and four domains go in the shared drawing: two and three overlap, without reaching a character; four fill it. */
const PLACES: Readonly<Record<number, readonly Place[]>> = {
  2: [
    [0, 0, 18],
    [12, 12, 18],
  ],
  3: [
    [7, 0, 16],
    [0, 14, 16],
    [14, 14, 16],
  ],
  4: [
    [0, 0, 15],
    [15, 0, 15],
    [0, 15, 15],
    [15, 15, 15],
  ],
};

/** The gap an overlapping circle leaves around itself: cut out of the one below, so any ground shows through. */
const GAP = 1.5;
/** The fine line inside the edge that keeps a logo in the ground's own color round. */
const EDGE = 0.5;

/** One domain's circle; `over` are the circles lying on it. */
function Face({ domain, place: [x, y, size], over = [] }: { domain: Domain; place: Place; over?: readonly Place[] }) {
  const url = useDomainLogo(domain);
  const [ground, ink] =
    useStore(
      (s) =>
        TINTS[
          domainTint(
            domain.id,
            s.snap.domains.map((d) => d.id),
          )
        ],
    ) ?? TINTS[0];
  const mask = `domain-${useId().replace(/:/g, "")}`;
  const r = size / 2;
  const center = { cx: x + r, cy: y + r };
  return (
    <g data-domain-mark={domain.id} data-logo={url ? "" : undefined}>
      <mask id={mask}>
        <circle {...center} r={r} fill="white" />
        {over.map(([ox, oy, other]) => (
          <circle key={`${ox},${oy}`} cx={ox + other / 2} cy={oy + other / 2} r={other / 2 + GAP} fill="black" />
        ))}
      </mask>
      <g mask={`url(#${mask})`}>
        {url ? (
          <image href={url} x={x} y={y} width={size} height={size} preserveAspectRatio="xMidYMid slice" />
        ) : (
          <>
            <circle {...center} r={r} className={ground} />
            <text x={center.cx} y={center.cy} fontSize={r} textAnchor="middle" dominantBaseline="central" className={`font-semibold ${ink}`}>
              {domainLabel(domain.name)}
            </text>
          </>
        )}
        <circle {...center} r={r - EDGE / 2} fill="none" strokeWidth={EDGE} className="stroke-line-strong" />
      </g>
    </g>
  );
}

/**
 * A domain's round logo (foundations §Icons and marks); without one, the first character of its name on the domain's own
 * tint, drawn as a picture so it scales with the circle. The caller sets the size and says the name.
 */
export function DomainMark({ domain, className }: { domain: Domain; className: string }) {
  return (
    <svg viewBox={`0 0 ${SINGLE} ${SINGLE}`} className={`shrink-0 ${className}`} aria-hidden="true">
      <Face domain={domain} place={[0, 0, SINGLE]} />
    </svg>
  );
}

/** Every domain at once: the first four, in the order joined, each lying over the one before it. */
export function DomainMarks({ domains }: { domains: readonly Domain[] }) {
  const shown = domains.slice(0, 4);
  const places = PLACES[shown.length] ?? [];
  return (
    <svg viewBox={`0 0 ${GROUP} ${GROUP}`} className="size-domain-group shrink-0" aria-hidden="true">
      {shown.map((d, i) => {
        const place = places[i];
        return place && <Face key={d.id} domain={d} place={place} over={shown.length < 4 ? places.slice(i + 1) : []} />;
      })}
    </svg>
  );
}
