import { expect, test } from "bun:test";
import { allowsFrameNavigation } from "../src/main/frame-navigation";

test("only the app loads a preview or PDF, and the preview cannot navigate any frame", () => {
  const main = { processId: 1, frameToken: "app", url: "file:///app/renderer/index.html" };
  const shell = "file:///app/renderer/file-preview.html";
  const preview = { processId: 2, frameToken: "preview", url: shell + "#section" };
  const initial = { frame: { processId: 1, frameToken: "child", url: "about:blank" }, initiator: { ...main }, isMainFrame: false };
  for (const url of [shell, "blob:null/pdf"]) {
    for (const initiator of [null, { ...main, frameToken: "other" }, { ...main, processId: 2 }]) {
      expect(allowsFrameNavigation({ ...initial, url, initiator }, main, shell)).toBe(false);
    }
  }
  expect(allowsFrameNavigation({ ...initial, url: main.url, isMainFrame: true }, main, shell)).toBe(true);
  for (const url of [shell, "blob:null/pdf", "chrome-extension://pdf/viewer.html"]) {
    expect(allowsFrameNavigation({ ...initial, url }, main, shell)).toBe(true);
  }
  // HTTP(S) frame requests reach this guard so cancellation preserves the current document.
  for (const url of ["https://example.org/", "http://example.org/"]) {
    expect(allowsFrameNavigation({ ...initial, url }, main, shell)).toBe(false);
  }
  for (const url of [main.url, shell, "about:blank", "blob:null/other", "chrome-extension://pdf/", "data:text/html,other", "https://example.org/", "http://example.org/"]) {
    expect(allowsFrameNavigation({ frame: preview, initiator: preview, isMainFrame: false, url }, main, shell)).toBe(false);
    expect(allowsFrameNavigation({ frame: preview, initiator: null, isMainFrame: false, url }, main, shell)).toBe(false);
    expect(allowsFrameNavigation({ frame: main, initiator: preview, isMainFrame: true, url }, main, shell)).toBe(false);
  }
});
