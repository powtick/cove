import { domainLabel } from "@cove/backend/ops";
import { useDomainLogo } from "../data/domain-logos";
import type { Snapshot } from "../shared";

type Domain = Snapshot["domains"][number];

/**
 * A domain's round logo (foundations §Icons and marks); without one, the first two characters of its name on the neutral
 * `emblem` ground, drawn as a picture so they scale with the circle. The caller sets the size and says the name.
 */
export function DomainMark({ domain, className }: { domain: Domain; className: string }) {
  const url = useDomainLogo(domain);
  if (url) return <img src={url} alt="" data-domain-mark={domain.id} data-logo="" draggable={false} className={`shrink-0 rounded-full object-cover ${className}`} />;
  return (
    <svg viewBox="0 0 28 28" data-domain-mark={domain.id} className={`shrink-0 ${className}`} aria-hidden="true">
      <circle cx="14" cy="14" r="14" className="fill-emblem" />
      <text x="14" y="14" textAnchor="middle" dominantBaseline="central" className="fill-text text-caption font-semibold">
        {domainLabel(domain.name)}
      </text>
    </svg>
  );
}

/** Every domain at once: the first four logos side by side, two to a row, in the order joined. */
export function DomainMarks({ domains }: { domains: readonly Domain[] }) {
  return (
    <span className="grid grid-cols-2 place-items-center gap-domain-gap">
      {domains.slice(0, 4).map((d) => (
        <DomainMark key={d.id} domain={d} className="size-domain-sm" />
      ))}
    </span>
  );
}
