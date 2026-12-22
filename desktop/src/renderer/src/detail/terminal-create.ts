import tokens from "@design/tokens/tokens.json";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { Terminal } from "@xterm/xterm";

/** Lines kept above the screen (components §10). */
const SCROLLBACK = 5000;

/** The screen and the node's emulator must count the same cells, even within a single emoji. */
export function createTerminal(preview: boolean, theme: "light" | "dark", fontSize: number = tokens.terminal.fontSize): Terminal {
  const { fontWeight, fontWeightBold } = tokens.terminal;
  const term = new Terminal({
    fontFamily: tokens.font.terminal,
    fontSize,
    fontWeight,
    fontWeightBold,
    drawBoldTextInBrightColors: false,
    theme: tokens.terminal[theme],
    cursorBlink: false,
    cursorInactiveStyle: "outline",
    disableStdin: preview,
    convertEol: preview,
    scrollback: SCROLLBACK,
    macOptionClickForcesSelection: true,
    allowProposedApi: true,
  });
  term.loadAddon(new UnicodeGraphemesAddon());
  term.unicode.activeVersion = "15-graphemes";
  return term;
}
