import { generate } from "lean-qr";
import { toSvgPath } from "lean-qr/extras/svg";
import { useMemo } from "react";

/** Light modules around the code, as the QR standard asks; they sit inside the rounded square. */
const QUIET_ZONE = 4;

/**
 * A pairing link as a QR code, encoded with lean-qr like the one `cove hub pair` draws in a terminal. Dark modules on
 * a light ground in both themes (`.qr`); the square is `qr` wide whatever the link's length.
 */
export function Qr({ text, label }: { text: string; label: string }) {
  // The pairing countdown redraws every second; the code only changes with the link.
  const code = useMemo(() => generate(text), [text]);
  const span = code.size + 2 * QUIET_ZONE;
  return (
    <svg role="img" aria-label={label} viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${span} ${span}`} className="qr size-qr shrink-0 rounded-card" shapeRendering="crispEdges">
      <path d={toSvgPath(code)} fill="currentColor" />
    </svg>
  );
}
