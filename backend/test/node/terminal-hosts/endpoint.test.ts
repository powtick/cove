// Where the default hc session listens: HC_SOCKET, else the config's socket, else the runtime dir, else
// /run/user/<uid> when it exists, else the state dir (herdr-core docs/security.md).
import { expect, test } from "bun:test";

import { herdrCoreSocketPath, herdrCoreStartCommand } from "../../../src/node/terminal-hosts/herdr-core/endpoint.js";

const base = { home: "/home/me", uid: 501, dirExists: () => true };

test("$HC_SOCKET wins over everything", () => {
  const path = herdrCoreSocketPath({ ...base, env: { HC_SOCKET: "/custom/core.sock", XDG_RUNTIME_DIR: "/run/user/501" }, readFile: () => 'socket = "/from/config.sock"' });
  expect(path).toBe("/custom/core.sock");
});

test("the config's top-level socket wins over the runtime dir", () => {
  const readFile = (path: string) => (path === "/home/me/.config/herdr-core/config.toml" ? 'socket = "/from/config.sock" # short path\nnotes_quiet = 3\n' : undefined);
  expect(herdrCoreSocketPath({ ...base, env: { XDG_RUNTIME_DIR: "/run/user/501" }, readFile })).toBe("/from/config.sock");
});

test("a socket key under a table does not count", () => {
  const readFile = () => '[templates]\nsocket = "/from/table.sock"\n';
  expect(herdrCoreSocketPath({ ...base, env: { XDG_RUNTIME_DIR: "/run/user/501" }, readFile })).toBe("/run/user/501/herdr-core/default.sock");
});

test("uses $XDG_CONFIG_HOME for the config file", () => {
  const seen: string[] = [];
  const readFile = (path: string) => {
    seen.push(path);
    return undefined;
  };
  herdrCoreSocketPath({ ...base, env: { XDG_CONFIG_HOME: "/tmp/config", XDG_RUNTIME_DIR: "/run/user/501" }, readFile });
  expect(seen).toEqual(["/tmp/config/herdr-core/config.toml"]);
});

test("uses $XDG_RUNTIME_DIR next", () => {
  expect(herdrCoreSocketPath({ ...base, env: { XDG_RUNTIME_DIR: "/run/user/501" } })).toBe("/run/user/501/herdr-core/default.sock");
});

test("uses /run/user/<uid> when the runtime directory exists", () => {
  expect(herdrCoreSocketPath({ env: {}, home: "/home/me", uid: 1000, dirExists: (path) => path === "/run/user/1000" })).toBe("/run/user/1000/herdr-core/default.sock");
});

test("falls back to the session's state directory", () => {
  expect(herdrCoreSocketPath({ env: {}, home: "/Users/me", uid: 501, dirExists: () => false })).toBe("/Users/me/.local/state/herdr-core/default/default.sock");
  expect(herdrCoreSocketPath({ env: { XDG_STATE_HOME: "/tmp/state" }, home: "/Users/me", uid: 501, dirExists: () => false })).toBe("/tmp/state/herdr-core/default/default.sock");
});

const winBase = { home: "C:\\Users\\yazho", uid: 0, platform: "win32" as const, env: { USERNAME: "yazho", APPDATA: "C:\\Users\\yazho\\AppData\\Roaming" }, dirExists: () => false };

test("Windows defaults to the hc named pipe and accepts HC_SOCKET", () => {
  expect(herdrCoreSocketPath({ ...winBase, env: { ...winBase.env, HC_SOCKET: "\\\\.\\pipe\\custom-hc" } })).toBe("\\\\.\\pipe\\custom-hc");
  expect(herdrCoreSocketPath(winBase)).toBe("\\\\.\\pipe\\herdr-core-yazho-default.sock");
  expect(herdrCoreSocketPath({ ...winBase, env: { ...winBase.env, USERNAME: "Ya_zho-1" } })).toBe("\\\\.\\pipe\\herdr-core-Yazho1-default.sock");
});

test("Windows reads the top-level socket from %APPDATA% or XDG_CONFIG_HOME", () => {
  const seen: string[] = [];
  const readFile = (path: string) => {
    seen.push(path);
    return path === "C:\\Users\\yazho\\AppData\\Roaming\\herdr-core\\config.toml" || path === "D:\\cfg\\herdr-core\\config.toml" ? "socket = '\\\\.\\pipe\\from-config'\n" : undefined;
  };
  expect(herdrCoreSocketPath({ ...winBase, readFile })).toBe("\\\\.\\pipe\\from-config");
  expect(seen).toEqual(["C:\\Users\\yazho\\AppData\\Roaming\\herdr-core\\config.toml"]);
  expect(herdrCoreSocketPath({ ...winBase, env: { ...winBase.env, XDG_CONFIG_HOME: "D:\\cfg" }, readFile })).toBe("\\\\.\\pipe\\from-config");
  expect(seen.at(-1)).toBe("D:\\cfg\\herdr-core\\config.toml");
});

test("the start command finds hc under %LOCALAPPDATA% on Windows and uses the LaunchAgent on macOS", () => {
  const local = "C:\\Users\\yazho\\AppData\\Local";
  const hc = "C:\\Users\\yazho\\AppData\\Local\\Programs\\herdr-core\\hc.exe";
  expect(herdrCoreStartCommand({ platform: "win32", env: { LOCALAPPDATA: local }, exists: (path) => path === hc })).toEqual([hc, "server", "start"]);
  expect(herdrCoreStartCommand({ platform: "win32", env: { LOCALAPPDATA: local }, exists: () => false })).toEqual(["hc", "server", "start"]);
  expect(herdrCoreStartCommand({ platform: "linux", env: {}, exists: () => false })).toEqual(["hc", "server", "start"]);
  expect(herdrCoreStartCommand({ platform: "darwin", env: {}, exists: () => false })).toBeUndefined();
});
