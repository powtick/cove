import { describe, expect, test } from "bun:test";
import { accelerator, COMMANDS, type Host, SHORTCUTS, shortcutLabel } from "../src/shared/shortcuts";

describe("shortcut table", () => {
  test("no two commands share a combo on the same host", () => {
    for (const host of ["electron", "browser"] as Host[]) {
      const combos = COMMANDS.map((c) => JSON.stringify(SHORTCUTS[c][host])).filter((c) => c !== "null");
      expect(new Set(combos).size).toBe(combos.length);
    }
  });

  test("menu bar accelerators come from the electron column", () => {
    expect(accelerator("newSession")).toBe("CmdOrCtrl+N");
    expect(accelerator("toggleSidebar")).toBe("CmdOrCtrl+\\");
    expect(accelerator("back")).toBe("CmdOrCtrl+[");
    expect(accelerator("forward")).toBe("CmdOrCtrl+]");
    expect(shortcutLabel("forward", { host: "browser", os: "mac" })).toBe("⌥→");
    expect(accelerator("topicsModule")).toBe("CmdOrCtrl+1");
    expect(accelerator("sessionsModule")).toBe("CmdOrCtrl+2");
    expect(accelerator("inboxModule")).toBe("CmdOrCtrl+3");
    expect(accelerator("tasksModule")).toBe("CmdOrCtrl+4");
    expect(accelerator("pluginsModule")).toBe("CmdOrCtrl+5");
    expect(accelerator("devicesModule")).toBe("CmdOrCtrl+6");
    expect(accelerator("terminalFace")).toBe("CmdOrCtrl+Alt+2");
    expect(accelerator("interrupt")).toBe("CmdOrCtrl+.");
    expect(accelerator("files")).toBe("CmdOrCtrl+Alt+B");
    expect(accelerator("saveFile")).toBe("CmdOrCtrl+S");
  });

  test("a menu writes the shortcut of the host and system it runs on", () => {
    expect(shortcutLabel("closeSession", { host: "electron", os: "mac" })).toBe("⌘W");
    expect(shortcutLabel("closeSession", { host: "browser", os: "mac" })).toBe("⌥W");
    expect(shortcutLabel("closeSession", { host: "electron", os: "other" })).toBe("Ctrl+W");
    expect(shortcutLabel("terminalFace", { host: "electron", os: "mac" })).toBe("⌥⌘2");
    expect(shortcutLabel("terminalFace", { host: "electron", os: "other" })).toBe("Ctrl+Alt+2");
    expect(shortcutLabel("interrupt", { host: "electron", os: "mac" })).toBe("⌘.");
    expect(shortcutLabel("files", { host: "electron", os: "mac" })).toBe("⌥⌘B");
    expect(shortcutLabel("files", { host: "browser", os: "mac" })).toBe("⌥B");
    expect(shortcutLabel("saveFile", { host: "browser", os: "mac" })).toBe("⌥S");
  });
});
