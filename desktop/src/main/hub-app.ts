// The hub service put together for the app: the domain list in userData, credentials sealed by safeStorage,
// the real network and clock, the system notifications every domain's /notify keeps, and the window as the
// one place frames and states go.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readHardwareId } from "@cove/backend/hardware-id";
import { releasePlatform } from "@cove/backend/release";
import { app, type BrowserWindow, safeStorage } from "electron";
import { CHANNEL, type NoticeTarget } from "../shared/bridge";
import type { NoticeStrings } from "../shared/notice-text";
import strings from "../shared/strings.json";
import { systemClock } from "./clock";
import { RENDERER_DEV_URL } from "./config";
import { DomainStore, type ListFile, type Vault } from "./domains";
import { downloadFile, uploadFile } from "./files";
import { authInfo, type CoveClientInfo, health, logout, openAbp, openNotify, pair, presence } from "./http";
import { Hub, type HubOptions } from "./hub";
import { NoticeBoard } from "./notices";
import { systemNotices } from "./system-notices";

function listFile(path: string): ListFile {
  return {
    read: () => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    write: (text) => {
      // Whole or not at all: a crash mid-write must not lose the list.
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

const vault: Vault = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  seal: async (plain) => (await safeStorage.encryptStringAsync(plain)).toString("base64"),
  open: async (sealed) => {
    const encrypted = Buffer.from(sealed, "base64");
    const first = await safeStorage.decryptStringAsync(encrypted);
    return first.shouldReEncrypt ? (await safeStorage.decryptStringAsync(encrypted)).result : first.result;
  },
};

function clientInfo(hardwareId: string | undefined): CoveClientInfo {
  return {
    kind: "desktop",
    ...(hardwareId ? { hardware_id: hardwareId } : {}),
    app_version: app.getVersion(),
    // TODO(d4): the computer's own name (macOS: System Settings → General → Sharing), not the host name.
    device_name: hostname(),
    platform: releasePlatform(process.platform) ?? "linux",
    os_version: process.getSystemVersion(),
  };
}

/** The words of a notification, in the language the menu bar uses. */
function noticeStrings(): NoticeStrings {
  return strings[app.getLocale().startsWith("zh") ? "zh" : "en"];
}

/** The hub service, sending frames and states to whatever window `target` gives; a clicked notification goes to `openNotice`. */
export async function startHub(target: () => BrowserWindow | null, openNotice: (target: NoticeTarget) => void, updates: NonNullable<HubOptions["updates"]>): Promise<Hub> {
  const store = new DomainStore(listFile(join(app.getPath("userData"), "domains.json")), vault);
  const [hardwareId] = await Promise.all([readHardwareId(), store.ready]);
  const notices = new NoticeBoard({ os: await systemNotices(), file: listFile(join(app.getPath("userData"), "notices.json")), strings: noticeStrings, open: openNotice });
  const send = (channel: string, ...args: unknown[]) => {
    const win = target();
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  };
  return new Hub({
    store,
    updates,
    net: { network: () => JSON.stringify(networkInterfaces()), info: authInfo, health, open: openAbp, notify: openNotify, presence, pair, logout, uploadFile, downloadFile },
    clock: systemClock,
    random: Math.random,
    appVersion: app.getVersion(),
    client: () => clientInfo(hardwareId),
    notices,
    emit: {
      state: (hubId, state) => send(CHANNEL.hubState, hubId, state),
      frame: (hubId, link, bytes) => send(CHANNEL.hubFrame, hubId, link, bytes),
    },
  });
}

/** Whether `url` is the app's own page: the dev server while developing, the bundled index.html once packaged. */
export function isAppPage(url: string): boolean {
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return false;
  }
  const own = new URL(RENDERER_DEV_URL ?? pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href);
  if (own.protocol === "file:") return page.protocol === "file:" && page.pathname === own.pathname;
  return page.origin === own.origin;
}
