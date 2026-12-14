type Params = (number | number[])[];

interface Disposable {
  dispose(): void;
}

interface SequenceId {
  readonly prefix?: string;
  readonly intermediates?: string;
  readonly final: string;
}

/**
 * The hooks of xterm.js's parser this uses, by shape: the same in the browser build and the headless
 * one, and without the browser build's typings (they pull in the DOM library wherever they are read).
 */
export interface QueryParser {
  registerCsiHandler(id: SequenceId, callback: (params: Params) => boolean): Disposable;
  registerDcsHandler(id: SequenceId, callback: (data: string, params: Params) => boolean): Disposable;
  registerOscHandler(ident: number, callback: (data: string) => boolean): Disposable;
}

/** XTWINOPS requests that report something (window state, sizes, titles); the title stack (22, 23) is left alone. */
const WINDOW_REPORTS = new Set([11, 13, 14, 15, 16, 18, 19, 20, 21]);

/** The OSC the bridge's probe uses; only the bridge answers it. */
const OSC_PROBE = 7501;

const first = (params: Params): number => {
  const p = params[0];
  return typeof p === "number" ? p : 0;
};

/**
 * The terminal face never answers the program's queries. The node's emulator answers each one once,
 * for every client (ABP terminal.md, "Terminal queries: who answers"); xterm.js would answer them too,
 * and its answers would reach the PTY as if typed: twice, late, or from a window of another size.
 * Only the asking is swallowed: setting a color, the title stack and every other sequence stay xterm's.
 */
export function muteReplies(parser: QueryParser): Disposable[] {
  const swallow = () => true;
  const asks = (data: string) => data.includes("?");
  return [
    // Device attributes: primary, secondary, tertiary.
    parser.registerCsiHandler({ final: "c" }, swallow),
    parser.registerCsiHandler({ prefix: ">", final: "c" }, swallow),
    parser.registerCsiHandler({ prefix: "=", final: "c" }, swallow),
    // Device status and cursor position (ANSI and DEC forms), the color scheme.
    parser.registerCsiHandler({ final: "n" }, swallow),
    parser.registerCsiHandler({ prefix: "?", final: "n" }, swallow),
    // A mode's state (DECRQM), the terminal's name and version, the Kitty keyboard flags.
    parser.registerCsiHandler({ intermediates: "$", final: "p" }, swallow),
    parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, swallow),
    parser.registerCsiHandler({ prefix: ">", final: "q" }, swallow),
    parser.registerCsiHandler({ prefix: "?", final: "u" }, swallow),
    parser.registerCsiHandler({ final: "t" }, (params) => WINDOW_REPORTS.has(first(params))),
    // A setting's value (DECRQSS), a terminfo capability (XTGETTCAP).
    parser.registerDcsHandler({ intermediates: "$", final: "q" }, swallow),
    parser.registerDcsHandler({ intermediates: "+", final: "q" }, swallow),
    // Palette, foreground, background and cursor colors asked for with `?`.
    ...[4, 10, 11, 12].map((id) => parser.registerOscHandler(id, asks)),
    parser.registerOscHandler(OSC_PROBE, swallow),
  ];
}
