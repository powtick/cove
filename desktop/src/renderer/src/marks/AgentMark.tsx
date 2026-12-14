import { useId } from "react";
import { AGENT_LOGOS, type Agent, type Attention, LOGO_STROKE } from "../shared";
import { useStore } from "../store";

/**
 * An agent's own logo in its own colors (the one exception to "color only for state"); `mono` draws
 * it in the mark color. The shell has a neutral terminal icon.
 */
export function Logo({ agent, mono = false }: { agent: Agent; mono?: boolean }) {
  const logo = AGENT_LOGOS[agent];
  const gradientId = `logo-${useId().replace(/:/g, "")}`;
  const g = logo.gradient;
  return (
    <svg viewBox={logo.viewBox} className="size-full" aria-hidden="true">
      {g && !mono && (
        <defs>
          <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2}>
            {g.stops.map(([offset, color]) => (
              <stop key={offset} offset={offset} stopColor={color} />
            ))}
          </linearGradient>
        </defs>
      )}
      {logo.fills?.map((f) => (
        <path key={f.d.slice(0, 24)} d={f.d} fill={mono || f.brand === "currentColor" ? "currentColor" : f.brand === "gradient" ? `url(#${gradientId})` : f.brand} />
      ))}
      {logo.strokes && (
        <g fill="none" stroke="currentColor" strokeWidth={LOGO_STROKE} strokeLinecap="round" strokeLinejoin="round">
          {logo.strokes.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
      )}
    </svg>
  );
}

/**
 * Agent logo with its status dot on the lower right, cut out of the logo so it reads on any color.
 * Idle: no dot, faded. Offline (its machine or hub out of reach): the state is unknown, a hollow dot.
 */
export function AgentMark({ agent, attention, offline = false }: { agent: Agent; attention: Attention; offline?: boolean | undefined }) {
  const mono = useStore((s) => s.marks === "mono");
  const dot = offline || attention !== "idle";
  return (
    <span
      className="mark relative inline-flex size-mark shrink-0"
      data-agent={agent}
      data-mono={mono ? "" : undefined}
      data-attention={attention}
      data-dot={dot ? "" : undefined}
      data-conn={offline ? "offline" : undefined}
      aria-hidden="true"
    >
      <span className="mark-face flex size-full">
        <Logo agent={agent} mono={mono} />
      </span>
      {dot && <span className="dot" data-attention={attention} />}
    </span>
  );
}

/** The same dot on its own, for the end of a collapsed branch row. */
export function StatusDot({ attention }: { attention: Attention }) {
  return <span className="dot" data-attention={attention} aria-hidden="true" />;
}
