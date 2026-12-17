// Windows device facts and trash: the registry MachineGuid and the Recycle Bin through PowerShell.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readHardwareId } from "../../src/platform/hardware-id.js";
import type { CommandRunner } from "../../src/platform/process.js";
import { createOsTrashMover, recycleBinScript } from "../../src/platform/trash.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-win-facts-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("Windows hardware ID comes from the registry MachineGuid", async () => {
  const calls: string[][] = [];
  const guid = "9243ee49-d52c-4035-9fdd-cee30bd818f3";
  const id = await readHardwareId("win32", {
    exec: async (file, args) => {
      calls.push([file, ...args]);
      return {
        stdout: `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${guid.toUpperCase()}\r\n\r\n`,
      };
    },
  });
  expect(id).toBe(guid);
  expect(calls).toEqual([["reg", "query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"]]);
  expect(await readHardwareId("win32", { exec: async () => ({ stdout: "    MachineGuid    REG_SZ    00000000-0000-0000-0000-000000000000\r\n" }) })).toBeUndefined();
  expect(await readHardwareId("win32", { exec: async () => ({ stdout: "" }) })).toBeUndefined();
  expect(await readHardwareId("win32", { exec: async () => Promise.reject(new Error("reg failed")) })).toBeUndefined();
  expect(await readHardwareId("linux", { readFile: async () => "0123456789abcdef0123456789ABCDEF\n" })).toBe("0123456789abcdef0123456789abcdef");
});

test("trash on Windows sends files and directories to the Recycle Bin through PowerShell", async () => {
  const dir = makeTempDir();
  const file = join(dir, "bye.txt");
  const folder = join(dir, "old folder");
  writeFileSync(file, "bye");
  mkdirSync(folder);
  const calls: { program: string; args: readonly string[]; command: string }[] = [];
  const runner: CommandRunner = {
    async exec(program, args) {
      const encoded = args.at(-1) ?? "";
      calls.push({ program, args, command: Buffer.from(encoded, "base64").toString("utf16le") });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  const mover = createOsTrashMover({ runner });
  await mover.moveToTrash(file, { homeDir: dir, platform: "windows", nowMs: 1000 });
  await mover.moveToTrash(folder, { homeDir: dir, platform: "windows", nowMs: 1000 });
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ program: "powershell.exe" });
  expect(calls[0]?.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  expect(calls[0]?.command).toContain("$ErrorActionPreference = 'Stop'");
  expect(calls[0]?.command).toContain("DeleteFile(");
  expect(calls[0]?.command).toContain("'SendToRecycleBin'");
  expect(calls[0]?.command).toContain(file.replaceAll("'", "''"));
  expect(calls[1]?.command).toContain("DeleteDirectory(");
  expect(recycleBinScript("C:\\it's here\\file.txt", false)).toContain("'C:\\it''s here\\file.txt'");
  const failing = createOsTrashMover({ runner: { exec: async () => ({ exitCode: 1, stdout: "", stderr: "denied" }) } });
  await expect(failing.moveToTrash(file, { homeDir: dir, platform: "windows", nowMs: 1000 })).rejects.toThrow(/Recycle Bin/);
});
