import { describe, expect, test } from "bun:test";
import { accelerator, COMMANDS, domainKeyOf, type Host, SHORTCUTS, shortcutLabel } from "../src/shared/shortcuts";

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
    expect(accelerator("sessionsModule")).toBe("CmdOrCtrl+1");
    expect(accelerator("tasksModule")).toBe("CmdOrCtrl+2");
    expect(accelerator("devicesModule")).toBe("CmdOrCtrl+3");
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

describe("domain keys", () => {
  const press = (code: string, keys: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
    code,
    ctrlKey: !!keys.ctrl,
    metaKey: !!keys.meta,
    altKey: !!keys.alt,
    shiftKey: !!keys.shift,
  });

  test("⌃⌘1–⌃⌘9 are the first nine domains on a Mac", () => {
    expect(domainKeyOf(press("Digit1", { ctrl: true, meta: true }), "mac")).toBe(1);
    expect(domainKeyOf(press("Digit9", { ctrl: true, meta: true }), "mac")).toBe(9);
    expect(domainKeyOf(press("Digit0", { ctrl: true, meta: true }), "mac")).toBeNull();
  });

  test("they leave the modules, the faces and the system's screenshots alone", () => {
    expect(domainKeyOf(press("Digit1", { meta: true }), "mac")).toBeNull();
    expect(domainKeyOf(press("Digit1", { meta: true, alt: true }), "mac")).toBeNull();
    expect(domainKeyOf(press("Digit3", { meta: true, shift: true }), "mac")).toBeNull();
    expect(domainKeyOf(press("Digit1", { ctrl: true, meta: true, shift: true }), "mac")).toBeNull();
    expect(domainKeyOf(press("Digit1", { ctrl: true, meta: true }), "other")).toBeNull();
  });

  test("no key in the shortcut table switches a domain", () => {
    for (const host of ["electron", "browser"] as Host[]) {
      for (const c of COMMANDS) {
        const combo = SHORTCUTS[c][host];
        if (combo) expect(domainKeyOf(press(combo.code, { meta: !!combo.mod, alt: !!combo.alt, shift: !!combo.shift }), "mac")).toBeNull();
      }
    }
  });
});
