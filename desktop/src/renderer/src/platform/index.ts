import { useStore } from "../store";
import { browserPlatform, electronPreview } from "./browser";
import { bridge, electronPlatform } from "./electron";
import type { Platform } from "./types";

export type { Capabilities, Host, Os, Platform } from "./types";

const host = bridge();
const real = host ? electronPlatform(host) : null;
const browser = browserPlatform();
const preview = electronPreview();

/** True inside the Electron app; the dev panel and debug hooks only exist outside it. */
export const inElectron = real !== null;

/** The platform for a given preview choice (the dev panel can switch it; inside Electron it is always the real one). */
export function platformFor(previewHost: "electron" | "browser"): Platform {
  return real ?? (previewHost === "electron" ? preview : browser);
}

export function usePlatform(): Platform {
  return platformFor(useStore((s) => s.host));
}

export function currentPlatform(): Platform {
  return platformFor(useStore.getState().host);
}
