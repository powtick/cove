// Used by the node and Electron's main process. Only a stable platform identifier may merge two roles.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const defaultExecFile = promisify(execFile);

export interface HardwareIdDeps {
  /** Runs a helper program; tests pass a recorder. */
  readonly exec?: (file: string, args: readonly string[], options: { timeout: number }) => Promise<{ stdout: string | Buffer }>;
  readonly readFile?: (path: string) => Promise<string>;
}

const WINDOWS_MACHINE_GUID = /^\s*MachineGuid\s+REG_SZ\s+([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\s*$/im;

export async function readHardwareId(platform = process.platform, deps: HardwareIdDeps = {}): Promise<string | undefined> {
  const run =
    deps.exec ??
    (async (file: string, args: readonly string[], options: { timeout: number }) => {
      const result = await defaultExecFile(file, [...args], options);
      return { stdout: result.stdout };
    });
  const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
  if (platform === "darwin") {
    const result = await run("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { timeout: 3000 }).catch(() => undefined);
    const uuid = /"IOPlatformUUID"\s*=\s*"([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})"/i.exec(String(result?.stdout ?? ""))?.[1];
    if (uuid && !/^0+$/.test(uuid.replaceAll("-", ""))) return uuid.toUpperCase();
  }
  if (platform === "linux") {
    for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      const id = (await read(file).catch(() => "")).trim();
      if (/^[\da-f]{32}$/i.test(id) && !/^0+$/.test(id)) return id.toLowerCase();
    }
  }
  if (platform === "win32") {
    const result = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"], { timeout: 3000 }).catch(() => undefined);
    const guid = WINDOWS_MACHINE_GUID.exec(String(result?.stdout ?? ""))?.[1];
    if (guid && !/^0+$/.test(guid.replaceAll("-", ""))) return guid.toLowerCase();
  }
  return undefined;
}
