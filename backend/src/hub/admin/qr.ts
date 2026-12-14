// The pairing QR code `cove hub setup` and `cove hub pair` draw in a terminal: lean-qr encodes, this draws it with
// half-block characters, one text row for two rows of modules, so a module comes out roughly square.
import { generate } from "lean-qr";

/** Light modules around the code, as the QR standard asks. */
const QUIET_ZONE = 4;
/**
 * Black on white from the fixed part of the 256-colour palette (16 and 231), which terminal themes leave alone:
 * readers expect dark modules on a light ground, and the code has to read the same on a dark or a light terminal.
 */
const BLACK_ON_WHITE = "\x1b[38;5;16;48;5;231m";
const RESET = "\x1b[0m";
/** Indexed by (top module dark) * 2 + (bottom module dark); the foreground is a dark module, the background a light one. */
const HALF_BLOCKS = [" ", "▄", "▀", "█"] as const;

/** The code for `text` as terminal lines, quiet zone included; each line sets its own colours and resets them. */
export function terminalQr(text: string): string[] {
  const code = generate(text);
  const span = code.size + 2 * QUIET_ZONE;
  // Out of range reads as light, which is the quiet zone (and the half row under an odd last row).
  const dark = (x: number, y: number): number => (code.get(x - QUIET_ZONE, y - QUIET_ZONE) ? 1 : 0);
  const lines: string[] = [];
  for (let y = 0; y < span; y += 2) {
    let row = "";
    for (let x = 0; x < span; x++) row += HALF_BLOCKS[dark(x, y) * 2 + dark(x, y + 1)];
    lines.push(BLACK_ON_WHITE + row + RESET);
  }
  return lines;
}
