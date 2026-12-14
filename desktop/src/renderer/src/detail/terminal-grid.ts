import { TerminalDisplaySchema } from "@cove/backend/ops";
import tokens from "@design/tokens/tokens.json";

/** xterm.js measures the bounds at CSS pixel precision, then multiplies by the device scale.
 * WebGL also floors the advance to a whole device pixel. DOM retains the fraction. */
export function gridOptions(metrics: { width: number; fontBoundingBoxAscent: number; fontBoundingBoxDescent: number }, height: number, scale: number, gpu: boolean) {
  const advance = metrics.width * scale;
  const measured = Math.ceil((metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * scale);
  return {
    letterSpacing: gpu ? Math.round(advance) - Math.floor(advance) : 0,
    lineHeight: Math.max(1, Math.round(height * scale) / measured),
  };
}

/** The fitted screen excludes padding and the scrollbar. Its CSS size tracks the renderer in use, including DOM fallback. */
export function terminalDisplay(theme: "dark" | "light", screen: { width: number; height: number }, cols: number, rows: number, scale: number) {
  const { foreground: fg, background: bg, cursor } = tokens.terminal[theme];
  return TerminalDisplaySchema.safeParse({ fg, bg, cursor, cell: [Math.round((screen.width * scale) / cols), Math.round((screen.height * scale) / rows)] }).data;
}
