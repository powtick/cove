import { HARDWARE_MARKS, type Hardware } from "../shared";

/**
 * A device row's hardware (components §1): a laptop, a Mac mini, a Mac Studio, a server or a desktop, drawn like the
 * line icons beside it (design/tokens/marks.js) at the icon size, in the current colour. Decoration: the row names it.
 */
export function HardwareMark({ hardware, className = "" }: { hardware: Hardware; className?: string }) {
  return (
    <svg
      viewBox={HARDWARE_MARKS.viewBox}
      aria-hidden="true"
      data-hardware={hardware}
      fill="none"
      stroke="currentColor"
      strokeWidth={HARDWARE_MARKS.stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-icon shrink-0 ${className}`}
    >
      {HARDWARE_MARKS.marks[hardware].map((part) =>
        "dot" in part ? (
          <circle key={part.dot.join()} cx={part.dot[0]} cy={part.dot[1]} r={part.dot[2]} fill="currentColor" stroke="none" />
        ) : (
          <path key={part.d} d={part.d} {...(part.width ? { strokeWidth: part.width } : {})} />
        ),
      )}
    </svg>
  );
}
