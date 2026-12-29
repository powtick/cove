// One xterm.js terminal for the terminal face: made, fitted, wired to the session's PTY and taken
// down again. What a key does lives in terminal-input.ts, which queries stay unanswered in
// terminal-replies.ts; the face (TerminalFace.tsx) draws around it.

import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import tokens from "@design/tokens/tokens.json";
import { type RefObject, useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import type { TerminalSource } from "../data/setup-terminal";
import { currentPlatform, type Os } from "../platform";
import { useStore } from "../store";
import { createTerminal } from "./terminal-create";
import { gridOptions, terminalDisplay } from "./terminal-grid";
import { terminalKey } from "./terminal-input";
import { muteReplies } from "./terminal-replies";

const { fontHeight } = tokens.terminal;
const fontFamily = tokens.font.terminal;

/** Load all language subsets before xterm caches a single glyph measurement. */
async function loadFont(fontSize: number): Promise<TextMetrics | undefined> {
  const [family] = fontFamily.split(",");
  const faces = [...document.fonts].filter((face) => `"${face.family.replaceAll('"', "")}"` === family);
  await Promise.all(faces.map((face) => face.load()));
  const ctx = new OffscreenCanvas(1, 1).getContext("2d");
  if (!ctx) return;
  ctx.font = `${fontSize}px ${fontFamily}`;
  return ctx.measureText("W");
}

/** While the window is dragged the PTY is asked for a size this long after the last change, not on every step. */
const RESIZE_SETTLE_MS = 80;

/** One open terminal: what the menus, the find bar and the face's effects reach. */
export interface Live {
  readonly term: Terminal;
  readonly search: SearchAddon;
  /** Fits the cells to the face now and asks the PTY for that size at once. */
  readonly fit: () => void;
}

/** Where a session's terminal comes from; null for a bare one (the preview), undefined while it is not there yet. Give the hook the same function each time. */
export type TerminalSourceOf = (id: string) => TerminalSource | null | undefined;

/**
 * The terminal for session `id`, open in `ref` once the mono font is in; null until then. In the App `source`
 * gives the session's PTY over the hub (keys out, screen in); the preview gets a bare terminal.
 * While `shown` says it is hidden it keeps its size and asks the PTY for none.
 */
export function useXterm(ref: RefObject<HTMLDivElement | null>, id: string, source: TerminalSourceOf, shown: RefObject<boolean>, fontSize: number = tokens.terminal.fontSize): Live | null {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const pty = source(id);
    if (pty === undefined) return;
    const os = currentPlatform().os;
    const term = createTerminal(pty === null, useStore.getState().theme, fontSize);
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon((event, uri) => openLink(event, uri, os)));
    const muted = muteReplies(term.parser);
    const encoder = new TextEncoder();
    const typing = pty ? [term.onData((data) => pty.type(encoder.encode(data))), term.onBinary((data) => pty.type(Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff)))] : [];
    term.attachCustomKeyEventHandler((e) => onKey(term, e, os));
    let alive = true;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let offScreen: (() => void) | undefined;
    let metrics: TextMetrics | undefined;
    let gpu = false;
    let scale = 0;
    const report = () => {
      if (!pty || !shown.current) return;
      const screen = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
      if (!screen) return;
      const display = terminalDisplay(useStore.getState().theme, screen, term.cols, term.rows, scale);
      if (display) pty.resize(term.cols, term.rows, display);
    };
    const fitTo = (now: boolean) => {
      // Hidden, or not laid out yet: the PTY keeps its size.
      if (!shown.current || el.clientWidth === 0 || el.clientHeight === 0) return;
      if (scale !== window.devicePixelRatio) {
        scale = window.devicePixelRatio;
        if (metrics) term.options = gridOptions(metrics, fontSize * fontHeight, scale, gpu);
      }
      fit.fit();
      if (!pty) return;
      clearTimeout(settle);
      if (now) report();
      else settle = setTimeout(report, RESIZE_SETTLE_MS);
    };
    const observer = new ResizeObserver(() => fitTo(false));
    runDetached(
      "load_terminal_font",
      loadFont(fontSize).then((font) => {
        if (!alive) return;
        metrics = font;
        term.open(el);
        // The preview uses DOM rows for its design checks.
        if (pty)
          gpu = drawOnGpu(term, () => {
            gpu = false;
            scale = 0;
            fitTo(true);
          });
        fitTo(true);
        // What came since the picture (before React mounted the terminal, or while the font loaded) is drawn at once.
        if (pty) offScreen = pty.onScreen((bytes) => term.write(bytes));
        observer.observe(el, { box: "device-pixel-content-box" });
        setLive({ term, search, fit: () => fitTo(true) });
      }),
    );
    return () => {
      alive = false;
      clearTimeout(settle);
      offScreen?.();
      for (const d of [...typing, ...muted]) d.dispose();
      observer.disconnect();
      term.dispose();
      setLive(null);
    };
  }, [ref, id, source, shown, fontSize]);
  return live;
}

/** A key the terminal does something of its own with (terminal-input.ts); false keeps xterm out of it. */
function onKey(term: Terminal, e: KeyboardEvent, os: Os): boolean {
  const key = terminalKey(e, os);
  if (key.kind === "xterm") return true;
  if (e.type !== "keydown" || key.kind === "app") return false;
  if (key.kind === "copy") {
    if (!term.hasSelection()) return false;
    runDetached("copy_terminal", navigator.clipboard?.writeText(term.getSelection()));
  } else if (key.kind === "send") term.input(key.data, true);
  else if (key.kind === "selectAll") term.selectAll();
  else term.clear();
  e.preventDefault();
  return false;
}

/** ⌘-click (Ctrl elsewhere) opens a web link in the browser; a plain click stays a click in the terminal. */
function openLink(event: MouseEvent, uri: string, os: Os): void {
  if (!(os === "mac" ? event.metaKey : event.ctrlKey) || !/^https?:\/\//i.test(uri)) return;
  window.open(uri, "_blank", "noopener,noreferrer");
}

/** GPU drawing; without WebGL2, or once the GPU drops the context, xterm's DOM renderer draws instead. */
function drawOnGpu(term: Terminal, onFallback: () => void): boolean {
  try {
    const gpu = new WebglAddon();
    gpu.onContextLoss(() => {
      gpu.dispose();
      onFallback();
    });
    term.loadAddon(gpu);
    return true;
  } catch {
    return false;
  }
}
