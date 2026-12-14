// Where the default hc session listens: HC_SOCKET, else the config's socket, else the runtime dir, else
// /run/user/<uid> when it exists, else the state dir (herdr-core docs/security.md).
import { expect, test } from "bun:test";

import { herdrCoreSocketPath } from "../../../src/node/terminal-hosts/herdr-core/endpoint.js";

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
