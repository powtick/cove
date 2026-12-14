// The desktop renderer uses styled runs for ANSI (SGR) output in tool lines and background details.
// Colors are the terminal palette's CSS variables
// (`--t-red`, `--t-bright-green`, from design/tokens `terminal`), or rgb() for the 256 colors.

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
const SGR = /\x1b\[([\d;]*)m/;

/** @typedef {{ text: string, color?: string | undefined, bold?: boolean | undefined, dim?: boolean | undefined }} Run */

/**
 * xterm's 256-color palette above the first 16.
 * @param {number} n
 */
function color256(n) {
  if (n < 16) return `var(--t-${n < 8 ? "" : "bright-"}${NAMES[n % 8]})`;
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    // design-lint: allow H5 (xterm's own 256-color palette, computed like xterm does)
    return `rgb(${v} ${v} ${v})`;
  }
  const i = n - 16;
  const level = (/** @type {number} */ c) => (c === 0 ? 0 : 55 + c * 40);
  // design-lint: allow H5 (same palette)
  return `rgb(${level(Math.floor(i / 36))} ${level(Math.floor(i / 6) % 6)} ${level(i % 6)})`;
}

/**
 * One line as runs of text with their style; the escape codes themselves are gone.
 * @param {string} line
 * @returns {Run[]}
 */
export function ansiRuns(line) {
  /** @type {Run[]} */
  const runs = [];
  /** @type {Omit<Run, "text">} */
  let style = {};
  for (const [i, part] of line.split(SGR).entries()) {
    if (i % 2 === 1) {
      const codes = part === "" ? [0] : part.split(";").map(Number);
      for (let k = 0; k < codes.length; k++) {
        const c = codes[k] ?? 0;
        if (c === 0) style = {};
        else if (c === 1) style = { ...style, bold: true };
        else if (c === 2) style = { ...style, dim: true };
        else if (c === 22) style = { ...style, bold: false, dim: false };
        else if (c === 39) style = { ...style, color: undefined };
        else if (c >= 30 && c <= 37) style = { ...style, color: `var(--t-${NAMES[c - 30]})` };
        else if (c >= 90 && c <= 97) style = { ...style, color: `var(--t-bright-${NAMES[c - 90]})` };
        else if (c === 38 && codes[k + 1] === 5) {
          style = { ...style, color: color256(codes[k + 2] ?? 7) };
          k += 2;
        }
      }
      continue;
    }
    if (part) runs.push({ text: part, ...Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined && v !== false)) });
  }
  return runs;
}

/**
 * The line without escape codes (copying, measuring).
 * @param {string} line
 */
export const stripAnsi = (line) =>
  line
    .split(SGR)
    .filter((_, i) => i % 2 === 0)
    .join("");
