import { LOGO } from "../shared";

export function CoveLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
      <path d={LOGO.ring} stroke="currentColor" strokeWidth={LOGO.ringWidth} strokeLinecap="round" />
      <circle cx={LOGO.dot.cx} cy={LOGO.dot.cy} r={LOGO.dot.r} fill="currentColor" />
    </svg>
  );
}
