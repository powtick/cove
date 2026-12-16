/**
 * What the renderer may ask of whatever hosts it. Interface code only talks to this; the two
 * implementations are ./electron.ts (the desktop app) and ./browser.ts (a plain browser tab, later
 * the PWA). A capability that is false hides its entry point instead of showing a dead control.
 */

import type { NoticeTarget, UpdateBridge } from "../../../shared/bridge";
import type { Command, Host } from "../../../shared/shortcuts";
import type { ZoomMove } from "../../../shared/zoom";

export type { Host };

/** Only what changes the UI: which modifier the shortcut table's `mod` means. */
export type Os = "mac" | "other";

export interface Capabilities {
  /** A native menu bar. */
  menuBar: boolean;
  /** cove:// links that open a session. */
  deepLinks: boolean;
  /** Start at login. */
  launchAtLogin: boolean;
  /** The OS draws window controls inside our top-left corner (macOS traffic lights): leave room. */
  insetWindowControls: boolean;
}

export interface Platform {
  readonly host: Host;
  readonly os: Os;
  /** A browser standing in for the Electron host (dev preview): draws placeholder window controls. */
  readonly preview: boolean;
  readonly capabilities: Capabilities;
  readonly update: UpdateBridge;
  windowAction(action: "close" | "minimize" | "zoom"): void;
  moveZoom(move: ZoomMove): void;
  /** Whether the native View menu can return or go forward in this module. */
  setNavigation(back: boolean, forward: boolean): void;
  setLaunchAtLogin(on: boolean): Promise<void>;
  /** Returns an unsubscribe function. */
  onOpenUrl(handler: (url: string) => void): () => void;
  /** A system notification was clicked (the main process shows them): open its session. Returns an unsubscribe function. */
  onOpenNotice(handler: (target: NoticeTarget) => void): () => void;
  /** Commands chosen in the native menu bar (the only place that lists shortcuts). Returns an unsubscribe function. */
  onCommand(handler: (command: Command) => void): () => void;
  /**
   * The OS highlight color (#RRGGBB) now and on every change, null when the host has none: a browser
   * gets it from CSS `AccentColor` where supported, else the token's system blue. Returns an unsubscribe function.
   */
  onAccentColor(handler: (color: string | null) => void): () => void;
  /** Where a file dropped on the window is on this computer; null in a browser, which never says. */
  pathForFile(file: File): string | null;
}
