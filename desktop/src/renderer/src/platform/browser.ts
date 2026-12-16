import { createPreviewUpdate } from "./preview-update";
import type { Os, Platform } from "./types";

const noop = () => undefined;
export const previewUpdate = createPreviewUpdate(typeof location === "undefined" ? "" : location.search);

function browserOs(): Os {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "mac" : "other";
}

/** A plain browser tab (and later the PWA): no menu bar, no window controls, no start at login. */
export function browserPlatform(): Platform {
  return {
    host: "browser",
    update: previewUpdate,
    os: browserOs(),
    preview: false,
    capabilities: { menuBar: false, deepLinks: false, launchAtLogin: false, insetWindowControls: false },
    windowAction: noop,
    moveZoom: noop,
    setNavigation: noop,
    setLaunchAtLogin: () => Promise.resolve(),
    onOpenUrl: () => noop,
    onOpenNotice: () => noop,
    onCommand: () => noop,
    onAccentColor: () => noop,
    pathForFile: () => null,
  };
}

/**
 * The browser pretending to be the macOS Electron app, so the dev server shows what the app shows:
 * the Electron capabilities and shortcuts, and placeholder traffic lights. Actions do nothing.
 */
export function electronPreview(): Platform {
  return {
    ...browserPlatform(),
    host: "electron",
    os: "mac",
    preview: true,
    capabilities: { menuBar: true, deepLinks: true, launchAtLogin: true, insetWindowControls: true },
  };
}
