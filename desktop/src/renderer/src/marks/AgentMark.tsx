import { useId } from "react";
import { AGENT_LOGOS, type Agent, type Attention, LOGO_STROKE } from "../shared";
import { useStore } from "../store";
import { useSpinSync } from "../ui/spinSync";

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
 * An agent's logo. State is never drawn on it (it goes to the end of the row, `StatusMark`): a seen session's
 * logo fades in its own colors (foundations §Icons and marks). Out of reach a session counts as idle, so it fades too.
 */
export function AgentMark({ agent, attention }: { agent: Agent; attention: Attention }) {
  const mono = useStore((s) => s.marks === "mono");
  return (
    <span className="mark relative inline-flex size-mark shrink-0" data-agent={agent} data-mono={mono ? "" : undefined} data-quiet={attention === "idle" ? "" : undefined} aria-hidden="true">
      <Logo agent={agent} mono={mono} />
    </span>
  );
}

/**
 * A session's state at the end of its row (foundations §Colors): running turns, needs you, error and done-unseen
 * are still dots, idle draws nothing. Out of reach the state is unknown: a hollow dot.
 */
export function StatusMark({ attention, offline = false }: { attention: Attention; offline?: boolean | undefined }) {
  const ref = useSpinSync(!offline && attention === "working");
  if (!offline && attention === "idle") return null;
  return <span ref={ref} className="dot" data-attention={offline ? "offline" : attention} aria-hidden="true" />;
}
