import type { Bridge } from "../../../shared/bridge";
import type { Platform } from "./types";

/** The window with the preload bridge on it. Declared here only, so no other file can reach it. */
interface HostWindow extends Window {
  cove?: Bridge;
}

/** The preload bridge, missing in a plain browser tab. */
export function bridge(): Bridge | undefined {
  return (window as HostWindow).cove;
}

export function electronPlatform(b: Bridge): Platform {
  const mac = b.os === "darwin";
  return {
    host: "electron",
    update: b.update,
    os: mac ? "mac" : "other",
    preview: false,
    capabilities: { menuBar: true, deepLinks: true, launchAtLogin: mac || b.os === "win32", insetWindowControls: mac },
    windowAction: (action) => b.windowAction(action),
    moveZoom: (move) => b.moveZoom(move),
    setNavigation: (back, forward) => b.setNavigation(back, forward),
    setLaunchAtLogin: (on) => b.setLaunchAtLogin(on),
    onOpenUrl: (handler) => b.onOpenUrl(handler),
    onOpenNotice: (handler) => b.onOpenNotice(handler),
    onCommand: (handler) => b.onCommand(handler),
    onAccentColor: (handler) => b.onAccentColor(handler),
    pathForFile: (file) => b.pathForFile(file) || null,
  };
}
