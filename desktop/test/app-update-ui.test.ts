import { describe, expect, test } from "bun:test";
import { makeT } from "../../design/strings/format.js";
import type { DomainNotice } from "../src/renderer/src/data/settings-ops";
import { createPreviewUpdate } from "../src/renderer/src/platform/preview-update";
import { devicesFrameWords, domainNoticeActionKind, domainNoticeText, shouldShowDevicesBanner } from "../src/renderer/src/settings/domain-notice";
import { hasAppUpdate, needsUpdateEntryDot, updateFailureKey, updatePercent } from "../src/renderer/src/settings/update";
import type { UpdateFailure, UpdateState } from "../src/shared/bridge";
import strings from "../src/shared/strings.json";

describe("client update renderer helpers", () => {
  test("hasAppUpdate and needsUpdateEntryDot distinguish available, required, and non-updatable builds", () => {
    const cases: Array<{ state: UpdateState; has: boolean; entryDot: boolean }> = [
      { state: { kind: "none", required: false }, has: false, entryDot: false },
      // Old hub or non-updatable build: required alone never lights update controls or dots.
      { state: { kind: "none", required: true }, has: false, entryDot: false },
      { state: { kind: "available", version: "0.2.1", required: false }, has: true, entryDot: false },
      { state: { kind: "available", version: "0.2.1", required: true }, has: true, entryDot: true },
      { state: { kind: "downloading", version: "0.2.1", received: 42, total: 100, required: false }, has: true, entryDot: false },
      { state: { kind: "downloading", version: "0.2.1", received: 42, total: 100, required: true }, has: true, entryDot: true },
      { state: { kind: "preparing", required: false }, has: true, entryDot: false },
      { state: { kind: "preparing", required: true }, has: true, entryDot: true },
      { state: { kind: "ready", version: "0.2.1", required: false }, has: true, entryDot: false },
      { state: { kind: "ready", version: "0.2.1", required: true }, has: true, entryDot: true },
      { state: { kind: "failed", reason: "download", required: false }, has: true, entryDot: false },
      { state: { kind: "failed", reason: "move_to_applications", required: true }, has: true, entryDot: true },
    ];
    for (const c of cases) {
      expect(hasAppUpdate(c.state)).toBe(c.has);
      expect(needsUpdateEntryDot(c.state)).toBe(c.entryDot);
    }
  });

  test("shared updatePercent floors progress consistently between main and renderer", () => {
    expect(updatePercent(0, 100)).toBe(0);
    expect(updatePercent(42, 100)).toBe(42);
    expect(updatePercent(996, 1000)).toBe(99);
    expect(updatePercent(1000, 1000)).toBe(100);
  });

  test("every failure reason and update label resolves cleanly in zh and en", () => {
    const tZh = makeT(strings.zh);
    const tEn = makeT(strings.en);
    const reasons: UpdateFailure[] = ["move_to_applications", "download", "integrity", "prepare", "install"];
    for (const reason of reasons) {
      const key = updateFailureKey(reason);
      expect(tZh(key)).not.toBe(key);
      expect(tEn(key)).not.toBe(key);
      expect(tZh(key).length).toBeGreaterThan(0);
      expect(tEn(key).length).toBeGreaterThan(0);
    }
    expect(tZh(updateFailureKey("move_to_applications"))).toBe("将 Cove 移到「应用程序」后再更新");
    expect(tEn(updateFailureKey("move_to_applications"))).toBe("Move Cove to Applications before updating");
    expect(tZh("settings.update.to", { v: "0.2.1" })).toBe("更新到 0.2.1");
    expect(tEn("settings.update.to", { v: "0.2.1" })).toBe("Update to 0.2.1");
    expect(tZh("settings.update.downloading", { p: 42 })).toBe("正在下载 42%");
    expect(tEn("settings.update.downloading", { p: 42 })).toBe("Downloading 42%");
    expect(tZh("settings.update.preparing")).toBe("正在准备");
    expect(tEn("settings.update.preparing")).toBe("Preparing");
    expect(tZh("settings.update.restart")).toBe("重启以完成更新");
    expect(tEn("settings.update.restart")).toBe("Restart to finish updating");
    expect(tZh("conn.updateApp")).toBe("更新 App");
    expect(tEn("conn.updateApp")).toBe("Update App");
  });

  test("DomainNoticeBanner and DevicesPage FrameHead say client_outdated once and gate Update App on canUpdate", () => {
    const tZh = makeT(strings.zh);
    const tEn = makeT(strings.en);
    const outdated: DomainNotice = { kind: "client_outdated", minVersion: "0.2.0" };
    const plainOutdated: DomainNotice = { kind: "client_outdated" };

    expect(domainNoticeText(tZh, outdated)).toBe("需要更新 App（最低版本 0.2.0）");
    expect(domainNoticeText(tEn, outdated)).toBe("App update required (minimum 0.2.0)");
    expect(domainNoticeActionKind(outdated, false, true)).toBeNull();
    expect(domainNoticeActionKind(outdated, true, false)).toBe("update_app");
    expect(domainNoticeActionKind({ kind: "hub_outdated" }, true, true)).toBe("retry");
    expect(domainNoticeActionKind({ kind: "hub_outdated" }, true, false)).toBeNull();
    expect(domainNoticeActionKind({ kind: "credential_unreadable" }, false, false)).toBe("pair_again");

    // On DevicesPage, FrameHead owns client_outdated (including minVersion in live mode); the banner omits it.
    expect(shouldShowDevicesBanner(outdated)).toBe(false);
    expect(shouldShowDevicesBanner(plainOutdated)).toBe(false);
    expect(shouldShowDevicesBanner({ kind: "credential_unreadable" })).toBe(true);
    expect(shouldShowDevicesBanner({ kind: "wrong_hub" })).toBe(true);
    expect(shouldShowDevicesBanner(null)).toBe(false);
    expect(devicesFrameWords(tZh, "client_outdated", outdated)).toBe("需要更新 App（最低版本 0.2.0）");
    expect(devicesFrameWords(tZh, "client_outdated", null)).toBe("需要更新 App");
    expect(devicesFrameWords(tZh, "hub_outdated", null)).toBe("中枢需要更新");
    expect(devicesFrameWords(tZh, "unreachable", null)).toBe("无法连接");
  });

  test("preview updater transitions states and dismissPairing clears only unpaired offers", async () => {
    const u = createPreviewUpdate("?update=available&required=1&pairing=1");
    const seen: UpdateState[] = [];
    const off = u.onState((s) => seen.push(s));
    expect(seen.at(-1)).toEqual({ kind: "available", version: "0.2.1", required: true });

    await u.dismissPairing();
    expect(seen.at(-1)).toEqual({ kind: "none", required: false });

    const inFlight = createPreviewUpdate("?update=available&required=1&pairing=1");
    const history: UpdateState[] = [];
    inFlight.onState((s) => history.push(s));
    await inFlight.start();
    expect(history.at(-1)).toEqual({ kind: "downloading", version: "0.2.1", received: 42, total: 100, required: true });
    await inFlight.dismissPairing();
    expect(history.at(-1)).toEqual({ kind: "downloading", version: "0.2.1", received: 42, total: 100, required: false });
    inFlight.set({ kind: "ready", version: "0.2.1", required: false });
    await inFlight.install();
    expect(history.at(-1)).toEqual({ kind: "none", required: false });
    off();
  });
});
